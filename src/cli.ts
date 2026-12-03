import { once } from "node:events";
import { resolve } from "node:path";
import { need, number } from "./core/values.js";
import { serve } from "./http/server.js";
import { BookStore } from "./store/book.js";
import { verifyBook } from "./operations/verify.js";
import { acceptance } from "./operations/acceptance.js";

async function main(arguments_:string[]):Promise<void> {
  const [mode,path,portArgument,...extra]=arguments_;
  need(!extra.length,"ARGS","命令参数过多",400);
  if (mode==="acceptance") {
    need(!path,"ARGS","验收使用临时台账",400);
    console.log(JSON.stringify(await acceptance(),null,2));
    return;
  }
  need(mode==="serve" || mode==="verify","ARGS","使用 serve [数据库] [端口]、verify 数据库或 acceptance",400);
  const filename=resolve(path ?? "field.sqlite");
  if (mode==="verify") {
    need(path && !portArgument,"ARGS","核验须给出已有台账路径",400);
    const {existsSync}=await import("node:fs");
    need(existsSync(filename),"DB_PATH","找不到台账文件",404);
    const store=new BookStore(filename);
    try {
      const {sequence,state}=store.read();
      const findings=verifyBook(state);
      console.log(JSON.stringify({sequence,findings},null,2));
      process.exitCode=findings.length ? 1 : 0;
    } finally {
      store.close();
    }
    return;
  }
  const port=number(Number(portArgument ?? process.env.PORT ?? "3030"),"端口",1,65535);
  const store=new BookStore(filename);
  const server=serve(store);
  server.listen(port,"127.0.0.1");
  try {
    await once(server,"listening");
  } catch (error) {
    store.close();
    throw error;
  }
  console.log("现场登记服务已启动，端口 "+port);
  const close=()=>server.close(()=>store.close());
  process.once("SIGTERM",close);
  process.once("SIGINT",close);
}
main(process.argv.slice(2)).catch((error:unknown)=>{
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode=1;
});
