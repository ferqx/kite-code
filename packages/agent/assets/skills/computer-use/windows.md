---
name: computer-use
description: Inspect and operate authorized local desktop applications and native dialogs through accessibility controls.
required-capabilities: computer.execute
---

# Windows desktop applications

Use only computer_execute for a requested local application or native dialog. If the tool is missing, access is denied or the effect is uncertain, stop and tell the user. Never switch to Shell, install another executable or bypass a permission. Prefer dedicated tools for files, integrations and the built-in browser.

## Session and access

For a list or queue of independent records prefer the batch methods under Batch work. Use separate names for read and write plans. Checkpoints belong to Kite. A shared button can serve successive records only after the previous receipt is verified and its starting label disappears. For a known queue give the full ordered plan, including later records, and let the host reobserve each one. A button-only step is {action:"click",name:buttonLabel}. Keep record keys, step order, expected text, batch name and window unchanged for resume and review. Use the exact original items even when only one receipt is pending.

Up to 100 records per plan, 20 reads or 10 writes per call, subject to the 32-action budget. Preserve the results of each chunk and check pending, unmatched and uncertain. Observe a fresh page after scrolling or changing pages. For a changed window stop and recheck identity. Never substitute an ordinary click for a blocked batch.

A granted accessibility status means Windows UI Automation is available. A locked desktop, a different user session, or a higher-integrity target can still prevent access. Do not elevate, unlock or try another interface. APP_NOT_FOUND can mean the launch identifier was not resolved. Do not conclude that the program is absent.

Pass the exact application name as app, a short description of the step in the user's language without private data, and isolated JavaScript as code. Each call starts fresh. Await each operation and return the final expression. For example, to inspect ChatGPT, pass app ChatGPT and code `const view = await computer.snapshot(); view`. If it returns windows, choose the intended id with `await computer.snapshot({windowId})`. Ask when the target is unclear. Do not launch an application unless asked. Use `await computer.status()` for access checks and `await computer.launch()` to launch.

## Local browser navigation

When the user requests their computer's browser, use app `default-browser` unless the user explicitly names a browser. Do not choose Edge or Chrome yourself. To open a web page call `const opened = await computer.launch({url:"https://example.org/"}); await computer.snapshot({windowId:opened.window})` with the requested HTTP(S) URL. This requests a new window without activating it. Never type a URL into the address bar or click autocomplete suggestions. Verify the destination and visible page content in that window. If loading, observe again without launching again. Report sign-in or verification requirements and leave them to the user.

## Controls and readback

For the Windows Calculator use CalculatorApp. When asked to open it, call computer.launch() before inspecting its window. Use the actual localized control names or fresh refs, observe after each key and read the result from the display. A collapsed inline button may be expanded with computer.click when inspecting its details is part of the task. Never force a menu open or change focus.

For an authorized action take a fresh snapshot in the same script. Use its unique control name, window and state, for example `const view = await computer.snapshot(); await computer.click({windowId:view.window,state:view.state,name:"Add"}); await computer.snapshot({windowId:view.window})`. For an empty non-password field use computer.setValue with the same selector and text. Use only a control whose action matches the operation. With a ref, pass just {ref} or include both windowId and state from the same snapshot. For example, to inspect a disclosure, check its expanded state before clicking and verify the changed state afterward. A POLICY_DENIED response can mean the action might open a popup or take focus. Report that limitation.

## Wait and visual actions

`await computer.listApps()` is scoped to the requested executable. A tree can be restricted with `computer.snapshot({windowId,root:ref,includeBounds:true})` or `surface:"menu"`, `"sheet"` or `"popover"`. Use a root from the same window and surface. A skeleton is a read-only overview. Use `computer.type({ref,text})` only when offered on an empty, ordinary field. Do not overwrite existing content. If selection returns `applicationEffect:"unverified"`, inspect the dependent control or receipt without selecting again.

Use computer.wait({windowId,text,timeoutMs}) for visible text (1–15000 ms, default 5000). After observing the original window, use `computer.waitFor({event:"window-opened",windowId})` for a new same-process window, "focus-changed" for a focus transition or "surface-appeared"/"surface-dismissed" with surface. Do not repeat an action on timeout.

For approved paced input use `computer.type({ref,text,intervalMs:50})` only on an eligible empty field. Intervals are 1–2000 ms, at most 15 seconds in total. Verify the result. For a requested restore of a verifiably maximized background window, take a fresh unfiltered snapshot and use `computer.restore({windowId,state})` after review. Only for a requested change on a normal background window with the Windows nonactivation style, use `computer.maximize({windowId,state})` or `computer.minimize({windowId,state})` after individual review. Ordinary windows are refused. Restore cannot unminimize. Verify in listWindows and never force focus.

For a requested secondary or double click on a standard native button, use visual:true and an unfiltered `await computer.snapshot({windowId,includeBounds:true})`. In the same script, choose one unique named button with verified bounds. Use `await computer.rightClick({ref})` or `await computer.doubleClick({ref})` once after individual review. Double click requires native notification support. No imageRef is needed for this path. Inspect the effect separately. Stop on refusal or stale geometry.

For a verified background window, `computer.drag({imageRef,x,y,toX,toY,durationMs:300,releaseDelayMs:150})` accepts 120–1000 ms and 0–500 ms respectively. `computer.scroll({imageRef,x,y,deltaX,deltaY})` sends horizontal then vertical wheel increments. Positive moves right or down. Use integer deltas with total absolute value 1–2000. Use `modifiers:["Shift"]` only for a requested modified wheel gesture. Omit direction and amount. A partial gesture may have taken effect. Verify without replay.

Keep observations and ref use in one script. Each new computer_execute needs a fresh snapshot and new refs. For edits, compare all relevant fields and preserve unrelated settings. For a calculated quantity, verify its source row, eligibility, units and arithmetic before changing any fields. A matching difference on the window supports review but does not establish user authorization. Before a consequential click check the current changes against the request. If a review refuses, report the review decision accurately. Never work around it. A delivered_unverified click may already have changed data. Inspect the original window for a matching receipt and intended state, without clicking again. A changed view or successful read alone does not prove business success. Compare the receipt with the initial state to exclude an old result. If pending, keep reading the same window within the task limit. A verified form submission can block another click on that button across scripts in this run. Never switch controls or start a new run to retry. Distinguish an unsaved edit from a saved result.

Prefer semantic controls. Only when authorized to share a screenshot of this window with the model, use visual:true on computer_execute and return await computer.snapshot({windowId,gesture:"click"}). Choose the intended gesture before capture. Ordinary local preview does not share pixels. In the next call use visual:true with the returned single-use imageRef and original image pixels. Use computer.click({imageRef,x,y}), computer.doubleClick({imageRef,x,y}), computer.rightClick({imageRef,x,y}), computer.drag({imageRef,x,y,toX,toY}), computer.scroll({imageRef,x,y,direction,amount}) (up/down/left/right, 1–2000, default 600) or computer.press({imageRef,key}) (ArrowLeft/Right/Up/Down, Home, End, PageUp, PageDown, Ctrl+A for a native Edit only). Never change focus. After sent_unverified observe the window again. On a stale image inspect again. Never replay an uncertain action or switch to Shell.
