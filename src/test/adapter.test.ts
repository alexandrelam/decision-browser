import test from "node:test";
import assert from "node:assert/strict";
import {browser,transport} from "../browser.ts";
import {planSchema} from "../jev/tools.ts";

function fixture() {
  const page = {name:"Search",url:"https://example.org/"};
  const actions:string[][][]=[];
  const call = browser(async commands=>{
    if(commands[0][0]!=="snapshot"){actions.push(commands);return [];}
    return [{snapshot:'- textbox "field" [ref=e3]',refs:{e3:{role:"textbox",name:page.name}}},
      {result:{url:page.url,selects:[],text:"Welcome"}}];
  });
  const act = (operation:string,value?:string)=>call("jev_act",
    {operation,value,ref:"e3",expect:{role:"textbox",name:"Search"}});
  return {page,actions,act,observe:()=>call("jev_snapshot",{})};
}

test("typing and Enter use two ordered commands with a literal value",async()=>{
  const f=fixture();
  await f.observe();
  const text='ice cream & "fruit" | $HOME';
  assert.equal(await f.act("TYPE_AND_SUBMIT",text),"ok");
  assert.deepEqual(f.actions,[[["fill","@e3",text],["press","Enter"]]]);
});
test("a reused ref on a new URL is refused",async()=>{
  const f=fixture();
  await f.observe();
  f.page.url+="other";
  assert.match(String(await f.act("CLICK")),/^Error: stale/);
  assert.equal(f.actions.length,0);
});
test("a renamed control is refused",async()=>{
  const f=fixture();
  await f.observe();
  f.page.name="Send";
  assert.match(String(await f.act("CLICK")),/^Error: stale/);
  assert.equal(f.actions.length,0);
});
test("unsupported operations and missing text never execute",async()=>{
  const f=fixture();
  await f.observe();
  for(const op of ["EVAL","TYPE_TEXT","SELECT"])
    assert.match(String(await f.act(op)),/^Error:/);
  assert.equal(f.actions.length,0);
});
test("invalid session names fail before launching",()=>assert.throws(()=>transport("../abc")));
test("validate subgoals and reject accidental sensitive overrides",()=>{
  assert.equal(planSchema.safeParse({tabId:1,subgoals:[{goal:"Go"}]}).success,false);
  assert.equal(planSchema.safeParse({tabId:1,goal:"Go",allow_sensitive:"false"}).success,false);
});
