---
name: computer-use
description: Inspect and operate authorized local desktop applications and native dialogs through accessibility controls.
required-capabilities: computer.execute
---

# Windows desktop applications

Use only computer_execute for a requested local application or native dialog. If the tool is missing, access is denied or the effect is uncertain, stop and tell the user. Never switch to Shell, install another executable or bypass a permission. Prefer dedicated tools for files, integrations and the built-in browser.

## Session and access

A granted accessibility status means Windows UI Automation is available. A locked desktop, a different user session, or a higher-integrity target can still prevent access. Do not elevate, unlock or try another interface. APP_NOT_FOUND can mean the launch identifier was not resolved. Do not conclude that the program is absent.

Pass the exact application name as app, a short description of the step in the user's language without private data, and isolated JavaScript as code. Each call starts fresh. Await each operation and return the final expression. For example, to inspect ChatGPT, pass app ChatGPT and code `const view = await computer.snapshot(); view`. If it returns windows, choose the intended id with `await computer.snapshot({windowId})`. Ask when the target is unclear. Do not launch an application unless asked. Use `await computer.status()` for access checks and `await computer.launch()` to launch.

## Local browser navigation

When the user requests their computer's browser, use app `default-browser` unless the user explicitly names a browser. Do not choose Edge or Chrome yourself. To open a web page call `const opened = await computer.launch({url:"https://example.org/"}); await computer.snapshot({windowId:opened.window})` with the requested HTTP(S) URL. This requests a new window without activating it. Never type a URL into the address bar or click autocomplete suggestions. Verify the destination and visible page content in that window. If loading, observe again without launching again. Report sign-in or verification requirements and leave them to the user.

## Controls and readback

For the Windows Calculator use CalculatorApp. When asked to open it, call computer.launch() before inspecting its window. Use the actual localized control names or fresh refs, observe after each key and read the result from the display. A collapsed inline button may be expanded with computer.click when inspecting its details is part of the task. Never force a menu open or change focus.

For an authorized action take a fresh snapshot in the same script. Use its unique control name, window and state, for example `const view = await computer.snapshot(); await computer.click({windowId:view.window,state:view.state,name:"Add"}); await computer.snapshot({windowId:view.window})`. For an empty non-password field use computer.setValue with the same selector and text. Use only a control whose action matches the operation. With a ref, pass just {ref} or include both windowId and state from the same snapshot. For example, to inspect a disclosure, check its expanded state before clicking and verify the changed state afterward. A POLICY_DENIED response can mean the action might open a popup or take focus. Report that limitation.

## Wait and visual actions

Use computer.wait({windowId,text,timeoutMs}) for visible text (1–15000 ms, default 5000). A timeout is not permission to repeat an action.

Prefer semantic controls. Only when authorized to share a screenshot of this window with the model, use visual:true on computer_execute and return await computer.snapshot({windowId,gesture:"click"}). Choose the intended gesture before capture. Ordinary local preview does not share pixels. In the next call use visual:true with the returned single-use imageRef and original image pixels. Use computer.click({imageRef,x,y}), computer.doubleClick({imageRef,x,y}), computer.rightClick({imageRef,x,y}), computer.drag({imageRef,x,y,toX,toY}), computer.scroll({imageRef,x,y,direction,amount}) (up/down/left/right, 1–2000, default 600) or computer.press({imageRef,key}) (ArrowLeft/Right/Up/Down, Home, End, PageUp, PageDown, Ctrl+A for a native Edit only). Never change focus. After sent_unverified observe the window again. On a stale image inspect again. Never replay an uncertain action or switch to Shell.
