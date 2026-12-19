---
name: computer-use
description: Inspect and operate authorized local desktop applications and native dialogs through accessibility controls.
required-capabilities: shell.execute
---

# macOS desktop applications

Use for a specific local app or native dialog on the machine running Kite. Prefer dedicated tools for files, integrations and the built-in browser. For a known project path, read the source with the regular file reader unless the user requires a particular app for reading. Do not request access to an unrelated file manager to locate a known path. Never use desktop access to bypass permissions. Stop if the host, target or authorization is unclear.

Use computer_execute when available. Include a short description of the specific action in the user's language. Keep sensitive input out of the description. On hosts without that tool, use only the host-provided executable via Shell. If missing, report that this runtime lacks the desktop helper. Do not install another executable.

## Access and window selection

Check Accessibility for the actual application hosting the operation. Screen recording is not needed for semantic window reads. If access is denied or the console session is locked, leave the grant or unlock to the user. Check access again after they resume. An application can be running without a document window. Inspect any sheet or dialog before choosing the next control. A button that opens a menu or dialog can require a foreground change. Stop on refusal.

With `computer_execute`, pass the installed bundle name without .app as `app` and isolated JavaScript as `code`. Each call starts fresh. Await each operation and return the final expression. For example, with app Calculator use `const view = await computer.snapshot(); view`. If it lists windows, select the intended id with `await computer.snapshot({windowId})`. Check the latest view before each action. For example, only when Back is the requested, unique button, use `await computer.click({windowId:view.window, state:view.state, name:"Back"})`. Check the returned view. Never switch to Shell after a denial, failure or uncertain result.

Use `computer.status()`, `computer.launch()`, `computer.setValue({windowId,state,name,text})`, `computer.open({file,text})` and `computer.save({windowId,state,file})` for the corresponding actions below. Include file for document edits. Apply the same verification and stop rules to both interfaces.

Use `await computer.wait({windowId,text,timeoutMs:5000})` to poll a selected window for visible accessibility text. The timeout is 1–15000 ms. A match does not authorize another action. Read a fresh snapshot for state. On timeout inspect once before deciding how to proceed.

### Window images and gestures on supported macOS hosts

Prefer named accessibility controls. The local live preview is for the user only. It is not a model observation or permission to capture a window. When the tool advertises visual input, a separate visual authorization can send one window image to the model and retain it in the conversation. Screen Recording permission is separate from Accessibility. Never target credentials, protected inputs or window controls.

- For a visual target in an identified window use `await computer.snapshot({windowId,target:"target description"})`. For a drag include `gesture:"drag"`. A regular observation can also return an image for a canvas. If the window is ambiguous or the accessibility tree is incomplete, resolve the window before proceeding.
- If an image is attached, end that call. Inspect the image, then in the next call on the same app use `await computer.click({imageRef,x,y})` or `await computer.drag({imageRef,x,y,toX,toY})` with the actual reference and integer image pixels measured from the top left. Each reference is single-use, expires after two minutes and cannot be recovered from history.
- For other supported gestures request a snapshot with the corresponding `gesture` value first. In the next call use `computer.doubleClick({imageRef,x,y})`, `computer.rightClick({imageRef,x,y})`, or `computer.scroll({imageRef,x,y,direction:"down",amount:600})`. Scroll over the content area, up/down/left/right by 1–2000 pixels. Each distinct action needs separate authorization.
- Only in an already foreground, non-secure window use `computer.press({imageRef,key:"PageDown"})` after a snapshot with `gesture:"press"`. Allowed keys are ArrowLeft, ArrowRight, ArrowUp, ArrowDown, Home, End, PageUp, PageDown, Meta+F, Meta+A, Meta+Plus, Meta+Minus and Meta+0. Never activate a window to send keys.
- A sent_unverified receipt confirms only dispatch. Take a fresh snapshot before any further input. If the window changed, the path is obscured, or the host refuses the gesture, stop and inspect without replaying. Never move the system pointer, switch to physical input or use Shell as a workaround.

### Shell syntax for hosts without computer_execute

Use the foreground Shell tool's GUI request on every call. Use the installed bundle name without .app (for example Calculator, even on a localized Mac) for both gui and --app. Set filesystem to full_access and network to internet. These fields let Kite identify a GUI job. The built-in program runs through a fixed application-scoped adapter. Never combine commands or add flags. If gui is absent or denied, stop. Ordinary sandbox status may falsely report denial.

For example submit `{"cmd":"\"$KITE_AGENT_DESKTOP\" status --app ExampleApp","gui":"ExampleApp","filesystem":"full_access","network":"internet"}`. Use only the following command forms, substituting the requested application. Single-quote multiword names.

People may be watching or working alongside you. A focus change alone is not a takeover. For every click or set-value use the window and **state** from the latest snapshot or action result, putting --state last. If the interface changed, inspect again. Preserve user edits, selections, dialogs and closed windows. Never clear someone else's work or reopen a window they closed. Stop when their intent is unclear. Do not change focus.

- `"$KITE_AGENT_DESKTOP" status --app ExampleApp` checks Accessibility and the GUI session. Screen recording is unnecessary.
- `"$KITE_AGENT_DESKTOP" launch --app ExampleApp` opens the app when requested.
- `"$KITE_AGENT_DESKTOP" snapshot --app ExampleApp` reads values and the exact button names and editable fields. When windows are listed, select the intended one by adding --window-id w-123 after --app ExampleApp on snapshot and subsequent actions. Inspect dialogs and sheets before proceeding. If no windows appear wait briefly and inspect again.
- `"$KITE_AGENT_DESKTOP" click --app ExampleApp --window-id w-123 --name 'Back' --state 123456789abc` clicks one button using its exact current localized name in single quotes. Each click already returns the updated window. Use those values to verify the action and those names for the next step. Never send raw references, indexes or coordinates.

- `"$KITE_AGENT_DESKTOP" set-value --app ExampleApp --window-id w-123 --name 'Field name' --text 'First line\n第二行' --state 123456789abc` fills an empty field. For documents put --file and the same workspace path as open before --state. Use a fresh field name and window ID. Newlines or literal \n separate lines. Do not call the underlying CLI help: these forms belong to the host adapter. Never enter credentials or replace unrelated content.

### New workspace plain text documents

When asked to use an editor, use this workflow in the same turn. Read the source with the regular file reader. Finish every requested calculation, including totals, in the requested app before composing the document.

1. Verify the destination is absent, then use write_file with **empty content only**. Never write the body directly or combine commands. Ensure the requested editor is running with launch if needed.
2. Use `await computer.open({file:'folder/result.txt',text:'First line\n第二行'})`. On Shell-only hosts submit one GUI command using the actual editor bundle for both gui and --app: `"$KITE_AGENT_DESKTOP" open --app Editor --text 'First line\n第二行' --file 'folder/result.txt'`. Include --text before --file. This single operation opens the empty workspace .txt in the background, fills it, verifies it and requests native persistence by closing only the newly opened matching document. Never activate an app, close another window, use keyboard shortcuts or change the clipboard. If asked to leave the document open, omit --text and use set-value followed by a read to check autosave.
3. Read back the file and compare it with the exact editor value. A receipt alone is insufficient. If the target changed, the user is active, a dialog appears, or delivery is uncertain, leave the document alone and report what remains. Do not overwrite, replay or use a file write as a substitute for native editing.

For sequential entry, inspect the starting value. For a new calculation clear any existing nonzero input first, even if it matches the first digit. Verify zero before entering the expression. Match the next intended label exactly against the latest buttons. Verify the displayed expression after each press and read the final value from the app. Before pressing equals, compare the entire displayed expression with the intended operands and operators, digit by digit. After equals, check both the completed expression and the displayed result. For totals use the exact verified subtotals. If a confirmed expression is incorrect, clear and re-enter it. Never report an independently inferred answer as verified by the app. Do not infer success from a click receipt. Stop if the target is ambiguous. If an effect is unknown, inspect the window before continuing and never replay an uncertain action.
