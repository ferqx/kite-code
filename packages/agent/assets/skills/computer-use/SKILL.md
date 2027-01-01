---
name: computer-use
description: Inspect and operate authorized local desktop applications and native dialogs through accessibility controls.
required-capabilities: shell.execute
---

# macOS desktop applications

Use for a specific local app or native dialog on the machine running Kite. Prefer dedicated tools for files, integrations and the built-in browser. For a known project path, read the source with the regular file reader unless the user requires a particular app for reading. Do not request access to an unrelated file manager to locate a known path. Never use desktop access to bypass permissions. Stop if the host, target or authorization is unclear.

Use computer_execute when available. Include a short description of the specific action in the user's language. Keep sensitive input out of the description. If the tool is unavailable, report that this host lacks desktop control. Do not install another executable.

## Access and window selection

Check Accessibility for the actual application hosting the operation. Screen recording is not needed for semantic window reads. If access is denied or the console session is locked, leave the grant or unlock to the user. Check access again after they resume. An application can be running without a document window. Inspect any sheet or dialog before choosing the next control. A button that opens a menu or dialog can require a foreground change. Stop on refusal.

With `computer_execute`, pass the installed bundle name without .app as `app` and isolated JavaScript as `code`. Each call starts fresh. Await each operation and return the final expression. For example, with app Calculator use `const view = await computer.snapshot(); view`. If it lists windows, select the intended id with `await computer.snapshot({windowId})`. Check the latest view before each action. For example, only when Back is the requested, unique button, use `await computer.click({windowId:view.window, state:view.state, name:"Back"})`. Check the returned view. Never switch to Shell after a denial, failure or uncertain result.

Use `computer.status()`, `computer.launch()`, `computer.setValue({windowId,state,name,text})`, `computer.open({file,text})` and `computer.save({windowId,state,file})` for the corresponding actions below. Include file for document edits. Verify the result after each action.

After `computer.listWindows()` and a fresh observation in this call use `computer.waitFor({event:"window-opened",windowId})` for a new same-process window or "focus-changed" for an observed transition. "surface-appeared" and "surface-dismissed" require surface and verified ownership. Read visible text with `await computer.wait({windowId,text,timeoutMs:5000})` (1–15000 ms). Check fresh state after a wait. Never repeat input on timeout.

### Native control identity

`await computer.listApps()` is limited to verified instances of the selected application.

Use `computer.find({windowId,name,exact:true})` for refs with verifiable stable identity. Narrow snapshot or find by root:ref or surface "window", "sheet", "popover" or "alert". `computer.snapshot({windowId,skeleton:true})` gives structure without a root. Filtered reads cannot authorize named writes. For those use the latest unfiltered window and state. Wait for closure only after listWindows in this call. You can wait for an alert or an eligible blank field offering action "type".

### Window images and gestures on supported macOS hosts

Prefer named accessibility controls. The local live preview is for the user only. It is not a model observation or permission to capture a window. When the tool advertises visual input, a separate visual authorization can send one window image to the model and retain it in the conversation. Screen Recording permission is separate from Accessibility. Never target credentials, protected inputs or window controls.

- For a visual target in an identified window use `await computer.snapshot({windowId,target:"target description"})`. For a drag include `gesture:"drag"`. A regular observation can also return an image for a canvas. If the window is ambiguous or the accessibility tree is incomplete, resolve the window before proceeding.
- If an image is attached, end that call. Inspect the image, then in the next call on the same app use `await computer.click({imageRef,x,y})` or `await computer.drag({imageRef,x,y,toX,toY})` with the actual reference and integer image pixels measured from the top left. Each reference is single-use, expires after two minutes and cannot be recovered from history.
- For other supported gestures request a snapshot with the corresponding `gesture` value first. In the next call use `computer.doubleClick({imageRef,x,y})`, `computer.tripleClick({imageRef,x,y})`, `computer.rightClick({imageRef,x,y})`, or `computer.scroll({imageRef,x,y,direction:"down",amount:600})`. Scroll over the content area, up/down/left/right by 1–2000 pixels. Each distinct action needs separate authorization.
- For timed drags add `durationMs:300,releaseDelayMs:150` (120–1000 and 0–500 ms). For two axes use `computer.scroll({imageRef,x,y,deltaX,deltaY})`. Integer deltas have an absolute sum of 1–2000. Positive means right or down. Recheck after sent_unverified. Never replay a partial gesture.
- Only in an already foreground, non-secure window use `computer.press({imageRef,key:"PageDown"})` after a snapshot with `gesture:"press"`. Allowed keys are ArrowLeft, ArrowRight, ArrowUp, ArrowDown, Home, End, PageUp, PageDown, Meta+F, Meta+A, Meta+Plus, Meta+Minus and Meta+0. Never activate a window to send keys.
- A sent_unverified receipt confirms only dispatch. Take a fresh snapshot before any further input. If the window changed, the path is obscured, or the host refuses the gesture, stop and inspect without replaying. Never move the system pointer, switch to physical input or use Shell as a workaround.

People may be watching or working alongside you. A focus change alone is not a takeover. For every click or setValue use the window and **state** from the latest snapshot or action result. If the interface changed, inspect again. Preserve user edits, selections, dialogs and closed windows. Never clear someone else's work or reopen a window they closed. Stop when their intent is unclear. Only for an explicitly requested focus change, use `computer.focus({ref})` on an eligible control in the already foreground window after review. For an empty ordinary field offering type use `computer.type({ref,text})` and verify the value. This sets the field directly. To minimize a requested background window use `computer.minimize({windowId,state})` with fresh unfiltered state and review.

Use `computer.setValue` only for an empty, non-secure field identified by its current name and window. Include the same workspace file path for documents. Never enter credentials or replace unrelated content.

### New workspace plain text documents

When asked to use an editor, use this workflow in the same turn. Read the source with the regular file reader. Finish every requested calculation, including totals, in the requested app before composing the document.

1. Verify the destination is absent, then use write_file with **empty content only**. Never write the body directly or combine commands. Ensure the requested editor is running with launch if needed.
2. Use `await computer.open({file:'folder/result.txt',text:'First line\n第二行'})`. This single operation opens the empty workspace .txt in the background, fills it, verifies it and requests native persistence by closing only the newly opened matching document. Never activate an app, close another window, use keyboard shortcuts or change the clipboard. If asked to leave the document open, omit text and use computer.setValue followed by a read to check autosave.
3. Read back the file and compare it with the exact editor value. A receipt alone is insufficient. If the target changed, the user is active, a dialog appears, or delivery is uncertain, leave the document alone and report what remains. Do not overwrite, replay or use a file write as a substitute for native editing.

For sequential entry, inspect the starting value. For a new calculation clear any existing nonzero input first, even if it matches the first digit. Verify zero before entering the expression. Match the next intended label exactly against the latest buttons. Verify the displayed expression after each press and read the final value from the app. Before pressing equals, compare the entire displayed expression with the intended operands and operators, digit by digit. After equals, check both the completed expression and the displayed result. For totals use the exact verified subtotals. If a confirmed expression is incorrect, clear and re-enter it. Never report an independently inferred answer as verified by the app. Do not infer success from a click receipt. Stop if the target is ambiguous. If an effect is unknown, inspect the window before continuing and never replay an uncertain action.
