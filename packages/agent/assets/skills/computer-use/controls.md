## Batch work

For multiple records prefer checkpoints. Use `await computer.batch.windows([windowId])` for bounded reads and `await computer.batch.read(name,[{key,prefix}],{windowId})` for unique static lines. Names start with a letter then ASCII letters, digits, _ or -. Use a new name per job.
For authorized independent writes use `await computer.batch.run(name,[{key,requireText,steps:[{action:"setValue",name:label,text},{action:"click",name:button}],expectText}],{windowId,allowWrite:true,limit:3})`. Use distinct string keys, exact visible starting lines and distinct new receipt prefixes. Use exact names, empty fields, one final button. Windows also allows check and uncheck. No saved refs, visual actions or files. Never guess receipt text.
Check `computer.batch.status(name)`. Keep each chunk's results. Skip unmatched. Resume paused writes with `computer.batch.resume(name,items,options)`. For late receipts use only `computer.batch.review(name,items,{windowId})`. Both require the original full plan. Never retry unknown effects.
Reuse steps this run with `computer.flows.save(flow,steps)` using field instead of text. Inspect `computer.flows.list()` and `computer.flows.steps(flow)`. `computer.flows.run(flow,items,{batch:name,windowId,allowWrite:true})` takes fields instead of steps. Await calls.

## Query one window

`computer.listDisplays({windowId})` returns stable intersections and scale in Windows pixels or macOS points. Never use these as image coordinates. Recheck moved windows.

Check `computer.permissions()` and `computer.version()`. Identify the window via `computer.listWindows()` and `computer.listSurfaces({windowId})`. Filtered `computer.snapshot({windowId,maxDepth:12,compact:true,interactiveOnly:true,includeBounds:true})` cannot prove absence.

    const result = await computer.find({windowId,name:"Auto save",exact:true})
    if (result.truncated || result.totalMatches !== 1) return {unresolved:true}
    const control = result.matches[0]
    if (!control.ref) return {unresolved:true}
    const current = await computer.is({ref:control.ref,property:"checked"})
    if (!current.applicable) return {unresolved:true}
    return current.result

Find by observed name, role, text, description, value or exact nativeId. Missing or protected data cannot prove absence. Refs expire after reads, actions or window changes.

`computer.find({windowId,role:"button",states:["disabled=false"],actions:["click"],count:true})` combines filters. Unknown states cannot establish negatives. Choose count:true (no refs), first:true, last:true, nth:0 or limit. Verify the selected target.

- `computer.get({ref,property:"role"})` returns property and value for text, title, value, bounds, role or states when available. `computer.is({ref,property:"enabled"})` returns property, applicable and result for visible, enabled, selected, focused, expanded or checked. Keep private values out of the response.
- Use only actions listed on the current target. Prefer `computer.check({ref})` or `computer.uncheck({ref})` for a requested state. `computer.toggle({ref})` inverts a known state once. `computer.expand({ref})`, `computer.collapse({ref})`, `computer.select({ref,value:"Beta"})`, `computer.scrollTo({ref})` and `computer.scroll({ref,direction:"down",amount:3})` require native support. Semantic scroll accepts 1–100 units. A selected item can change without the application handling the change. Check a separate application result before relying on it.
- `computer.waitFor({element:ref,predicate:"enabled",timeoutMs:5000})` accepts exists, visible, enabled, actionable with action click or setValue, or value with a matching value string. Other forms take `{window:exactTitle}`, `{windowId,text}`, `{windowId,menu:"open"}` or closed, `{windowId,surface:"menu"}` or sheet or popover, or `{event:"window-closed",windowId}` for an observed window. Use 1–15000 ms, default 5000. Use `computer.waitFor({ms:250})` only for a necessary short delay. Recheck identity and state after waiting.
- To wait for exactly one matching accessible node use `computer.waitFor({windowId,text:"Ready",count:1,timeoutMs:5000})`. Matching normalizes case, accents and whitespace. Use count:0 only for absence in a complete read. A timeout cannot establish absence.

`computer.traceShow({action:"find",limit:8})` reviews this script (0–32, 0 means all). `computer.traceExport({limit:16})` attaches computer-trace.json once, excluding values, targets and native logs. Verify the attachment.

## Requested window changes

For requested `computer.moveWindow({windowId,state,x,y})` or `computer.resizeWindow({windowId,state,width,height})` use a new unfiltered snapshot in this script. Each requires review. Keep the background window inside one display work area. Recheck placement. Stop on refusal, geometry change or uncertainty. Never activate other windows, read notifications, use clipboard or clear text.
