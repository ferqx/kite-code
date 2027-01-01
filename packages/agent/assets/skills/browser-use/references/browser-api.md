# Scripted browser API

Use top-level await. For saved results follow browser_execute({resultRef,offset:nextOffset}) to null without reacquiring or replaying. Plain cells keep variables. Use return or console.log for results.

- browser.open(url), browser.tabs.new(url,{label:"draft"}) and browser.tabs.select(id) return handles. Labels are optional, unique for this task, 1–48 ASCII letters, digits, _ or -, starting with a letter. Avoid t followed by digits. Select with browser.tabs.select({label:"draft"}). browser.tabs.list() gives id, label if set, state, last known url and title. When truncated, use browser.tabs.list({url:lastKnownUrl}) for exact host matching. waitingForUser needs explicit continuation. canReattach needs fresh observation. lastUserAction is historical.
- confirmedInputs lists acknowledged operations in order, excluding unchanged checkboxes. Check it even on failure. Verify business outcomes separately.
- On released:true retire every id. On waiting_for_user report the result and wait for a new direct user instruction to continue. A fresh list may report resumeAvailable for a held tab; this proves new input provenance, not intent or authorization. When the user wants to continue, browser.tabs.resume(id) re-observes the specifically selected original, never replays input or reopens a closed page. Ordinary select/open cannot reclaim a held tab. For browser_tab_stale during authorized work, get a fresh list, match a unique original and select its current id in the same script. If the original cannot be identified, stop.
- tab.snapshot() selects the tab and returns url, title, text, snapshot, elements with role/name/ref, truncated and optional userAction. Return view.text explicitly when needed. tab.snapshot({expectUrl}) blocks input on unexpected_destination until a clean exact match. This condition follows the tab until satisfied. Only the selected tab accepts input.
- tab.getByRole(role,{name}) defaults to exact. Omit name for all matches. Use innerText() or allTextContents() to read again. tab.click(ref) and tab.fill(ref,text) require fresh refs.
- A same-origin link click may return `{linkNavigation:{status,destination?,observedUrl?}}`. This immediate observation and any historical outer hint cannot prove loading. Reobserve. If still needed, navigate to a verified exact destination without repeating the click. For an explicitly requested new tab use `link.click({newTab:true})` and select its tabId. This opens the verified eligible href once without running click handlers. No button or modifiers with newTab.
- If tab.press(key) returns keyReleaseSkipped, navigation interrupted the key. Inspect without replay. Use tab.scroll(direction,pixels) and verify the effect. tab.waitForText(text,timeoutMs) returns a matching line. Default 180000 ms, max 300000 ms. A pending result stops this batch. tab.navigate(url), tab.back(), tab.forward() and tab.reload() return fresh views. History is adjacent and same-origin.
- tab.screenshot() attaches an image. Use `tab.pointer({action,imageRef,from})` once with the latest plain viewport PNG and integer image pixels for click, tap or move. Drag and swipe require `to`. A two-point move needs steps or durationMs. Paths allow 1–24 steps and 0–2000 ms. Never retry interrupted input. On dialogOpened, tab.dialogs() returns {dialogs:[{dialogRef,type}]}. tab.dialog(dialogRef,response) accepts "accept" or "dismiss".
- browser.observePages([{url,observe,expect?,waitUntil?,timeoutMs?}]) visits known HTTP(S) URLs in order. Choose "text", "screenshot" or "both". expect takes finalUrl (defaults to url) and visibleText. Allow four images per result. A stop blocks later actions in this cell. Return the report or hand off. Never replay inputs. No live element refs.
- `browser.batch.read(name,[{key,url,expectText?}],{limit:10})` gives ordered text. `tab.batch.frames(descriptors)` reads same-origin children. `browser.batch.tabs(ids)` checks released titles only.
- `tab.batch.run(name,items,{allowWrite:true,limit:5})` uses {key,requireText?,steps,expectText}. See Batch work in SKILL.md for steps and evidence. `tab.batch.status(name)` gives progress. Continue paused plans intact. `tab.batch.review(name,items)` checks late receipts read-only. Never replay uncertain actions.
- return value keeps control unless verification requires automatic handoff. browser.handoff({result,reason,tabId}) releases for a human step or requested pause; reason and target are optional. The reason is descriptive, not an authorization. An explicit target must be a known tab; default release retains the original task group. browser.finish({result}) releases on completion. A direct JSON value without a result field is also returned as data. Reacquiring a released tab requires a new observation. Never replay an unresolved effect.

## Locate and verify

For an explicitly requested non-secret field, verify the exact URL and label. Stop on an incomplete view or challenge. Filling does not submit.

    const view = await tab.snapshot({expectUrl:formUrl})
    if (view.userAction) return await browser.handoff({result:{reason:view.userAction}})
    const matches = view.elements.filter(e => e.role === "textbox" && e.name === fieldLabel)
    if (view.truncated || matches.length !== 1) return {unresolved:true}
    const filled = await tab.fill(matches[0].ref, requestedText)
    if (filled?.dialogOpened) return {dialogs:(await tab.dialogs()).dialogs}
    const after = await tab.snapshot({expectUrl:formUrl})
    if (after.userAction) return await browser.handoff({result:{reason:after.userAction}})
    return {url:after.url, validationVisible:after.text.includes(validationLabel)}

Use `await tab.url()` or `await tab.title()` on the selected tab. `await tab.read({scope:{role:"main"},outline:true,filter:"Lake"})` returns text, url, title, truncated, any userAction and optional headings. Options are independent. `tab.snapshot({interactive:true,compact:true,depth:8})` filters rows (depth 0–48). Check unfiltered before claiming absence.

Use `await tab.snapshot({scope:{role:"main"},depth:4,delta:true,includeUrls:true})` for one exact role and optional exact name. Depth starts at the root. Fresh reads retire old refs. Check userAction first. urls pairs refs with eligible same-origin links (maxLinks 1–32, default 8). Check urlsIncomplete. Never infer omitted queries, fragments, credentials or sensitive paths. `getAttribute("href")` filters likewise. Delta compares consecutive identical filters on one document in this script, ignoring ref churn. Null means use the new view. For link changes use diffSnapshot with includeUrls on two complete views.

- `getByLabel(label)` matches an accessible form label. `getByText(text)` matches visible text or control names. These and `getByRole(role,{name,exact:false})` accept optional exact:false for case-sensitive substrings. Use a unique exact target for writes. `getByPlaceholder(text)`, `getByTitle(text)`, `getByAltText(text)` and `getByTestId(text)` match exact attributes. No arbitrary selectors or page JavaScript.
- Use `count()`, `allTextContents()` and `innerText()` to disambiguate. Use `first()`, `last()` or `nth(0)` only when order identifies the intended target. Locators resolve afresh. A truncated view or an ambiguous target cannot authorize an action.
- On an observed control use `getText()`, `getBox()`, `getStyles()`, `getAttribute("aria-expanded")`, `isVisible()`, `isEnabled()` or `isChecked()`. A missing allowed attribute gives null. A checkbox can be mixed. `getHTML()` returns a filtered tag structure without text, attributes, scripts or values. With an existing ref, use the tab method with that ref first, for example `tab.isEnabled(ref)`.
- Check `(await city.getValue()).matchesLastFill` or `(await list.getValue()).matchesLastSelection` against the last edit to that field. `inputValue()` is the same comparison. Missing proof returns verified:false. Never infer or overwrite an existing value.
- `fill(text)` replaces ordinary field text. `type(text)` appends. `selectOption({label:"Walk"})` works on tabs and frames. Plain option clicks require a unique enabled native single choice. Use `selectOption(["a","b"])` for multiple values or `selectOption(labels,{by:"label"})` for multiple labels. Use at most 16 distinct options. Check the result after each change. Prefer `check()` or `uncheck()` to a toggle.
- For authorized targets use `focus()`, `scrollIntoView()`, `hover()`, `doubleClick()` and `source.dragTo(destination)`. Resolve both drag locators on the same tab or use `tab.drag(fromRef,toRef)` from one view. Do not mix refs and locators.
- Use `await tab.waitForURL(expectedUrl,5000)` for an exact destination or a pattern with literal segments separated by *. Verify the final URL exactly before input. `tab.waitForLoadState("domcontentloaded",5000)` and `tab.waitForLoadState("load",5000)` describe document readiness. For controls use `locator.waitFor({state:"visible",timeoutMs:5000})`. Supported states are visible, hidden, attached and detached. Prefer an observable condition to `tab.waitForTimeout(ms)`. A timeout or cancellation does not undo earlier actions.

## Capture only the requested evidence

Use `const child = await tab.frame(descriptor)` for a descriptor from view.frames or `await tab.frames()`. Also accepts {name} or {url}. Check userAction and `await child.snapshot()`. `child.getByLabel("City")` and named roles are exact (optional `exact:true`). Repeat `child.frame(descriptor)` from child.frames() up to eight levels. `child.main()` returns the top tab. `child.waitForText(text,timeoutMs)` reads static text in that document only (default 5000 ms, max 30000). Never resubmit on timeout.

Child locators support count, getText, getAttribute, getBox, getStyles, isEnabled, isVisible, isChecked, fill, type, check, uncheck, click and `selectOption("Walk",{by:"label"})`. Verify DOM effects independently. Stop on changed, obscured, ambiguous, transformed or inaccessible frames.

Use `await browser.diffURL(firstUrl,secondUrl)` for authorized text comparison. Options include scope, depth, compact, waitUntil and timeoutMs. `{screenshot:true,image:true,threshold:0,fullPage:true}` adds pixel differences and a mask for compatible whole pages. Check compared. A stopped or incomplete read proves no comparison.

`await tab.a11y()` reports findings, lines, rules and skippedRules. Use `tab.a11y({scope:{role:"main"},rules:["unnamed_controls","heading_order"]})` or tags (names, headings, document, landmarks) instead of rules. Check frames separately with child.a11y(). No compliance verdict. For `await tab.diffSnapshot(before,options)` check truncated, start, removed and added.

    const clip = {x:0,y:0,width:320,height:160}
    const before = await tab.screenshot({clip})
    await tab.waitForText(expectedLabel,5000)
    const after = await tab.screenshot({clip})
    return await tab.diffScreenshot(before.imageRef,after.imageRef,0)

Use `await tab.getByRole("button",{name:"Apply"}).screenshot()` for a fully visible, stable control. `tab.screenshot({annotate:true})` supplies labels and `annotations`. `tab.screenshot({format:"jpeg",quality:83})` accepts quality 1–100. `tab.screenshot({fullPage:true})` requires complete paint evidence, up to 8192 px tall within budget. On refusal use viewport, never resize. Pick one of clip, fullPage or annotate. Only a fresh plain viewport PNG authorizes pointer input. Never capture protected content.

Use integer image pixels within the captured viewport. Crops are evidence only and cannot authorize pointer input. Compare matching regions on the same document within one script. The optional per-channel threshold is 0–255. Read changedPixels, totalPixels, ratio and any bounds. A visual change alone cannot prove success.

For a requested printable page use `const file = await tab.pdf()` and return its metadata. One successful script can attach one page.pdf up to 4 MiB. Verify the attachment on the outer receipt. Do not supply a path, capture verification steps or work around a refusal. Ordinary pages do not offer network recording, environment emulation or unrestricted tracing.

## Transfer requested files

A site may send files immediately. Verify the requested destination. Use `await tab.getByTestId("attachment").upload()` only on a unique empty input. The user selects and confirms filenames and destination. A multiple input allows up to four files. Limit 4 MiB total, local TXT, CSV, JSON, PNG, JPEG or PDF. Supply no paths or bytes. Check the receipt. Stop on cancellation, target change or uncertain delivery.

For a direct same-origin HTTP(S) or same-origin Blob download link with a download attribute, supported extension and matching media type, use the same tab and script throughout. Query strings, fragments, credentials and redirects are refused.

    const transfer = await tab.getByRole("link",{name:"Report"}).download({timeoutMs:500})
    const file = transfer.completed ? transfer : await tab.waitForDownload(transfer.downloadId,5000)
    if (!file.completed) return {pending:true}
    return await browser.finish({result:{name:file.name,bytes:file.bytes}})

A wait of 1–20000 ms limits only that wait. When pending, wait on the same id before leaving the page. Never start a second request for it. Pending receipts expire within 60 seconds or on release. Only metadata reaches the script. Check the outer download attachment. One successful script can attach one download up to 4 MiB alongside one page.pdf.

## Input, waits and reusable steps

- `locator.highlight(1000)` marks a control for 100–5000 ms. Use `locator.scroll("down",300)` for a panel or `tab.wheel(30,150)` for two axes, each ±2000. `tab.waitForLoadState("networkidle",5000)` waits for load and 500 ms of observed HTTP(S) quiet. Verify actual business state.
- `locator.click({button:"right",modifiers:["Shift"]})` and doubleClick allow left, middle or right and distinct Alt, Control, Meta, Shift. `locator.tap()` sends one touch. `source.dragTo(destination,{steps:8,durationMs:400})` permits 1–24 steps and 0–2000 ms. `tab.swipe({imageRef,from,direction:"left",amount:80})` uses finger direction on a fresh viewport image. Keep both points on the image.
- `locator.type(text,{clear:true,delayMs:20})` replaces only when requested. `tab.keyboard.type(text,{delayMs:20})` uses synthetic key events and browser editing on a verified ordinary selection. Trusted-key-only sites may refuse. `tab.keyboard.insertText(text)` skips key events. Limit 256 characters for typing, 0–1000 ms per key, 15 s total. No secrets. Stop on focus or selection change.
- Only when the host reports an ordinary empty prompt and the exact answer is authorized, use `tab.dialog(ref,"accept",text)`. The current Electron build rejects window.prompt(). Do not simulate one or attempt a private prompt.
- For a repeated operation in the same live document use `await tab.flows.save("city",[{action:"fill",label:"City",field:"city"}])`. Use a label or role and name. Up to 12 steps can count, getText, isEnabled, isVisible, isChecked, fill, check, uncheck or click. Inspect `tab.flows.list()` and `tab.flows.steps("city")` before `tab.flows.run("city",{fields:{city:"Hangzhou"},allowWrite:true})`. Supply values only at run time. Writes need authorization and allowWrite. Check completed and results. Never rerun a partially completed flow.
- See the skill for `browser.windows.new(url)`, `tab.keep("live")` and site tools. Only fresh opted-in tabs may invoke. Check `tab.webMCP.list()`, then `tab.webMCP.invoke(name,args)`. Follow only the original handle via `tab.webMCP.result(handle)` or `tab.webMCP.cancel(handle)`. No replay.
- `tab.screenshot({ifChanged:before.imageRef,threshold:0})` skips a repeated PNG on changed:false. Use identical viewport, clip, fullPage or annotate settings in one document. `tab.diffScreenshot(a.imageRef,b.imageRef,0,{image:true})` adds a black and white evidence mask. All images share the four-image budget.
- To discard a temporary tab only when explicitly requested, end with `return await tab.close()` on the first control of a tab created by tabs.new or newTab. A native confirmation and page consent are required. Never retry a refusal. Use finish to leave the tab open.
