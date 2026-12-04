import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { CensusError, code, enumeration, need, number, unique } from "../core/values.js";
import type { Actor } from "../core/values.js";
import type { BookStore } from "../store/book.js";
import { exportRelease, provenance } from "../release/export.js";
import { dailyReview } from "../review/daily_report.js";
import { batchHistory, previewBatch } from "../field/batches.js";
import { incidentView } from "../field/incidents.js";
import { intakeList } from "../frame/import_receipts.js";
import { getCampaign } from "../frame/directory.js";
import { attendance, monitoring } from "../operations/monitor.js";
import { runCommand } from "../service/commands.js";
import { districtStatus, eventView, formView, handoverQuery, releaseView, returnDetail, reviewQueue, targetHistory, taskQueue } from "../service/queries.js";

const roleNames=["coordinator","enumerator","reviewer","publisher"] as const;
const maximumBody=512*1024;

function identity(request:IncomingMessage):Actor {
  const id=code(request.headers["x-census-user"],"调用人员");
  const role=enumeration(request.headers["x-census-role"],roleNames,"调用角色");
  const list=request.headers["x-census-districts"];
  need(typeof list==="string" && list.length<=4000,"ACCESS","缺少可信区域权限",401);
  const districts=list.split(",").map(x=>code(x,"区域"));
  unique(districts,"授权区域");
  return {id,role,districts};
}

function respond(response:ServerResponse,status:number,value:unknown):void {
  const bytes=Buffer.from(JSON.stringify(value));
  response.writeHead(status,{
    "Content-Type":"application/json; charset=utf-8",
    "Content-Length":bytes.length,
    "Cache-Control":"no-store",
  });
  response.end(bytes);
}

async function bodyOf(request:IncomingMessage):Promise<unknown> {
  const type=request.headers["content-type"]?.split(";",1)[0]?.trim().toLowerCase();
  need(type==="application/json","TYPE","需提交 JSON 请求",415);
  const declared=request.headers["content-length"];
  if (declared!==undefined) {
    need(Number(declared)<=maximumBody,"SIZE","请求内容过大",413);
  }
  let seen=0;
  const parts:Buffer[]=[];
  for await(const item of request) {
    const bytes=Buffer.isBuffer(item) ? item : Buffer.from(String(item));
    seen+=bytes.length;
    if(seen<=maximumBody) {
      parts.push(bytes);
    }
  }
  need(seen<=maximumBody,"SIZE","请求内容过大",413);
  try {
    return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(parts)));
  } catch {
    throw new CensusError("JSON","请求不是 UTF-8 JSON",400);
  }
}

function queryNumber(url:URL,key:string,defaultValue?:number):number {
  const raw=url.searchParams.get(key);
  if (raw===null && defaultValue!==undefined) {
    return defaultValue;
  }
  need(raw!==null && /^\d+$/.test(raw),"QUERY","应提供整数查询参数："+key,400);
  return number(Number(raw),key,0,Number.MAX_SAFE_INTEGER);
}

async function handle(request:IncomingMessage,response:ServerResponse,store:BookStore):Promise<void> {
  const url=new URL(request.url ?? "/","http://127.0.0.1");
  if (request.method==="GET" && url.pathname==="/health") {
    respond(response,200,{ok:true});
    return;
  }
  const actor=identity(request);
  if (request.method==="POST" && url.pathname==="/commands") {
    const result=runCommand(store,actor,await bodyOf(request));
    respond(response,result.replayed ? 200 : 201,result);
    return;
  }
  if (request.method==="POST" && url.pathname==="/assignment-preview") {
    respond(response,200,previewBatch(store,actor,await bodyOf(request)));
    return;
  }
  const chunks=url.pathname.split("/");
  const [,prefix,campaign,kind,id,tail]=chunks;
  need(request.method==="GET" && prefix==="campaigns" && campaign && kind && chunks.length<=6,"ROUTE","接口不存在",404);
  if (kind==="district" && id && !tail) {
    respond(response,200,districtStatus(store,actor,campaign,code(id)));
    return;
  }
  if (kind==="tasks" && !id && !tail) {
    respond(response,200,taskQueue(store,actor,campaign));
    return;
  }
  if (kind==="form" && id && !tail) {
    respond(response,200,formView(store,actor,campaign,id,queryNumber(url,"at")));
    return;
  }
  if (kind==="review" && id && !tail) {
    respond(response,200,reviewQueue(store,actor,campaign,code(id),queryNumber(url,"limit",100)));
    return;
  }
  if (kind==="target" && id && !tail) {
    respond(response,200,targetHistory(store,actor,campaign,id));
    return;
  }
  if (kind==="return" && id && !tail) {
    respond(response,200,returnDetail(store,actor,campaign,id));
    return;
  }
  if (kind==="release" && id && (!tail || tail==="verify")) {
    respond(response,200,releaseView(store,actor,campaign,id,tail==="verify"));
    return;
  }
  if (kind==="export" && id && !tail) {
    const {state}=store.read();
    respond(response,200,exportRelease(state.publications,getCampaign(state.directory,campaign),id,actor));
    return;
  }
  if (kind==="provenance" && id && tail) {
    const {state}=store.read();
    respond(response,200,provenance(state.publications,getCampaign(state.directory,campaign),code(id),code(tail),actor));
    return;
  }
  if (kind==="intakes" && id && !tail) {
    const {state,sequence}=store.read();
    respond(response,200,{sequence,items:intakeList(state.intakes,getCampaign(state.directory,campaign),code(id),actor)});
    return;
  }
  if (kind==="incidents" && id && !tail) {
    const {state,sequence,now}=store.read();
    respond(response,200,{sequence,items:incidentView(state.incidents,state.roster,getCampaign(state.directory,campaign),actor,code(id),now)});
    return;
  }
  if (kind==="monitor" && id && !tail) {
    respond(response,200,monitoring(store,campaign,id,actor));
    return;
  }
  if (kind==="assignment-batches" && id && !tail) {
    respond(response,200,batchHistory(store,actor,campaign,code(id)));
    return;
  }
  if ((kind==="handovers" || kind==="handover" || kind==="ownership") && id && !tail) {
    respond(response,200,handoverQuery(store,actor,campaign,id));
    return;
  }
  if (kind==="review-report" && id && !tail) {
    respond(response,200,dailyReview(store,actor,campaign,code(id),queryNumber(url,"from"),queryNumber(url,"to")));
    return;
  }
  if (kind==="attendance" && id && !tail) {
    respond(response,200,attendance(store,campaign,code(id),actor,queryNumber(url,"from"),queryNumber(url,"to")));
    return;
  }
  if (kind==="events" && !id && !tail) {
    respond(response,200,eventView(store,actor,campaign,url.searchParams.get("district")??"",
      queryNumber(url,"after",0),queryNumber(url,"limit",100)));
    return;
  }
  throw new CensusError("ROUTE","接口不存在",404);
}

export function serve(store:BookStore) {
  const server=createServer({requestTimeout:20_000,maxHeaderSize:8192},(request,response)=>{
    handle(request,response,store).catch((error:unknown)=>{
      if (response.destroyed || response.headersSent) {
        response.destroy();
        return;
      }
      if (error instanceof CensusError) {
        respond(response,error.status,{code:error.code,message:error.message});
        return;
      }
      console.error(error);
      respond(response,500,{code:"INTERNAL",message:"服务暂时无法完成请求"});
    });
  });
  server.headersTimeout=12_000;
  server.maxRequestsPerSocket=100;
  return server;
}
