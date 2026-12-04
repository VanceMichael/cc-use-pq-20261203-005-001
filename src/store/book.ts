import { DatabaseSync } from "node:sqlite";
import type { Actor } from "../core/values.js";
import { code, digest, need, number, time } from "../core/values.js";
import type { Directory } from "../frame/directory.js";
import type { Roster } from "../field/roster.js";
import type { Forms } from "../forms/schema.js";
import type { Returns } from "../field/returns.js";
import type { Review } from "../review/decisions.js";
import type { Publications } from "../release/publication.js";

import type { Incidents } from "../field/incidents.js";
import type { Intakes } from "../frame/import_receipts.js";
import type { Handovers } from "../frame/handover.js";
import type { Selections } from "../review/selection.js";

export interface Book {
  incidents: Incidents;
  intakes: Intakes;
  directory: Directory;
  roster: Roster;
  forms: Forms;
  records: Returns;
  review: Review;
  publications: Publications;
  handovers: Handovers;
  selections: Selections;
}
const empty = (): Book => ({
  incidents:{items:{}},intakes:{},
  directory:{campaigns:{}},roster:{shifts:{},assignments:{},packets:{},batches:{}},
  forms:{versions:{}},records:{entries:{},deliveries:{}},
  review:{decisions:{}},publications:{closures:{},releases:{}},
  handovers:{items:{}},selections:{items:{}},
});
export interface Change {
  actor: Actor;
  key: string;
  command: string;
  data: unknown;
  expected?: number;
}
export interface Event {
  sequence: number;
  when: number;
  actor: string;
  command: string;
  campaign: string;
  district: string;
  subject: string;
}
export interface ActionResult {
  value: unknown;
  event: Pick<Event,"campaign"|"district"|"subject">;
}
export interface Commit {
  sequence: number;
  replayed: boolean;
  value: unknown;
}
export class BookStore {
  readonly #db: DatabaseSync;
  readonly #clock: () => number;

  constructor(path: string, clock: () => number = Date.now) {
    this.#db = new DatabaseSync(path);
    this.#clock = clock;
    this.#db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=5000;
      PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS census_head (
        id INTEGER PRIMARY KEY CHECK(id=1),
        sequence INTEGER NOT NULL,
        when_ms INTEGER NOT NULL,
        payload TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS census_requests (
        actor TEXT NOT NULL,
        id TEXT NOT NULL,
        hash TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY(actor,id)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS census_events (
        sequence INTEGER PRIMARY KEY,
        when_ms INTEGER NOT NULL,
        actor TEXT NOT NULL,
        command TEXT NOT NULL,
        campaign TEXT NOT NULL,
        district TEXT NOT NULL,
        subject TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS census_events_campaign ON census_events(campaign,district,sequence);
    `);
    this.#db.prepare("INSERT OR IGNORE INTO census_head VALUES(1,0,0,?)").run(JSON.stringify(empty()));
  }

  close(): void {
    this.#db.close();
  }

  read(): {sequence:number; now:number; state:Book} {
    const row=this.#db.prepare("SELECT sequence,when_ms,payload FROM census_head WHERE id=1").get();
    need(row,"STORE","找不到登记台账",500);
    return {
      sequence:Number(row.sequence),
      now:Math.max(Number(row.when_ms),time(this.#clock(),"服务时间")),
      state:JSON.parse(String(row.payload)) as Book,
    };
  }

  apply(change:Change,update:(state:Book,now:number)=>ActionResult):Commit {
    code(change.key,"请求编号");
    const actor=change.actor.role+":"+code(change.actor.id,"人员编号");
    const hash=digest({command:change.command,data:change.data,access:[...change.actor.districts].sort()});
    const expected=change.expected;
    if (expected!==undefined) {
      number(expected,"期望序号",0,Number.MAX_SAFE_INTEGER);
    }
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const prior=this.#db.prepare("SELECT hash,sequence,value FROM census_requests WHERE actor=? AND id=?")
        .get(actor,change.key);
      if (prior) {
        need(hash===prior.hash,"REPLAY_CONFLICT","该请求编号已用于另一项操作");
        this.#db.exec("COMMIT");
        return {sequence:Number(prior.sequence),value:JSON.parse(String(prior.value)),replayed:true};
      }
      const head=this.read();
      need(expected===undefined || expected===head.sequence,"STALE_SEQUENCE","台账已变化，请先重新查询");
      const next=head.sequence+1;
      const outcome=update(head.state,head.now);
      const value=JSON.stringify(outcome.value);
      this.#db.prepare("UPDATE census_head SET sequence=?,when_ms=?,payload=? WHERE id=1")
        .run(next,head.now,JSON.stringify(head.state));
      this.#db.prepare("INSERT INTO census_requests VALUES(?,?,?,?,?)").run(actor,change.key,hash,next,value);
      this.#db.prepare("INSERT INTO census_events VALUES(?,?,?,?,?,?,?)").run(next,head.now,actor,change.command,
        outcome.event.campaign,outcome.event.district,outcome.event.subject);
      this.#db.exec("COMMIT");
      return {sequence:next,value:outcome.value,replayed:false};
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  history(campaign:string,district:string,after:number,limit:number):Event[] {
    number(after,"审计游标",0,Number.MAX_SAFE_INTEGER);
    number(limit,"审计数量",1,300);
    const rows=this.#db.prepare(`SELECT sequence,when_ms,actor,command,campaign,district,subject
      FROM census_events WHERE campaign=? AND district=? AND sequence>? ORDER BY sequence LIMIT ?`)
      .all(campaign,district,after,limit);
    return rows.map(row=>({
      sequence:Number(row.sequence),when:Number(row.when_ms),actor:String(row.actor),command:String(row.command),
      campaign:String(row.campaign),district:String(row.district),subject:String(row.subject),
    }));
  }
}
