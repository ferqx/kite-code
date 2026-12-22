# Scripted browser API

Use top-level await. There is no cumulative call-count limit; await operations and continue as needed. For large immutable result bodies, use browser_execute({resultRef, offset: nextOffset}) until nextOffset is null; this reads the saved data without executing code or reacquiring the page. Plain cells keep variables. A top-level return, redeclaration or full parser buffer uses a local async function. Use return, console.log or an explicit release for results.

- browser.open(url), browser.tabs.new(url) and browser.tabs.select(id) return handles. browser.tabs.list() gives id, state, last known url and title. When truncated, use browser.tabs.list({url:lastKnownUrl}) for exact host matching. Never use a URL prefix. A waitingForUser tab is unavailable until the user explicitly continues. canReattach requires a fresh observation. lastUserAction is historical.
- confirmedInputs gives actual inputs in order, excluding unchanged checkboxes. Check it even on error. Use relevant earlier results too. Input alone cannot establish a business outcome.
- On released:true retire every id. On waiting_for_user report the result and wait for a new direct user instruction to continue. A fresh list may report resumeAvailable for a held tab; this proves new input provenance, not intent or authorization. When the user wants to continue, browser.tabs.resume(id) re-observes the specifically selected original, never replays input or reopens a closed page. Ordinary select/open cannot reclaim a held tab. For browser_tab_stale during authorized work, get a fresh list, match a unique original and select its current id in the same script. If the original cannot be identified, stop.
- tab.snapshot() returns url, title, text, snapshot (tree), elements with role/name/ref, truncated and optional userAction (verification prompt). Return view.text explicitly if needed. A snapshot selects the tab. Use tab.snapshot({expectUrl}) to require an exact return URL for this tab until a clean matching observation. A mismatch returns userAction=unexpected_destination and blocks input; the pending expectation follows the original tab across selections, and is consumed after the check succeeds. Later ordinary navigation is not constrained by that completed check. Only the selected tab accepts input.
- tab.getByRole(role,{name}) uses the exact name. Omit the name for all matches. innerText() and allTextContents() read again. Use click(), fill(text), check(), uncheck(), hover() or selectOption(value) on a unique match. fill supports ordinary text fields and editable textboxes. An empty option value is valid. tab.click(ref) and tab.fill(ref,text) require fresh refs.
- A click on a verified same-origin HTML link may return `{linkNavigation:{status,destination?,observedUrl?}}`. This is an immediate observation after the physical input, not confirmation that the link's destination loaded. A later snapshot may show navigation. If an independently checked page is unchanged and the user's objective calls for reading that exact destination, the observed address can be used with tab.navigate under normal authorization rather than repeating the click. Missing or unavailable destination is not a navigation hint. The outer tool receipt may retain the last historical link observation even when the script discards the click return.
- tab.press(key) may return {keyReleaseSkipped:true} if keyDown was acknowledged and a same-origin navigation replaced the document before keyUp could dispatch. Inspect the new page; do not replay the key. tab.scroll(direction,pixels), tab.waitForText(text,timeoutMs) up to 300000 ms. Omit timeoutMs for long tasks (180000 ms). A pending result stops the batch. Check the same page without repeating inputs. Check the actual scroll effect. An ambiguous panel may require focus. Wait returns the matching line at detection. tab.navigate(url), tab.back(), tab.forward() and tab.reload() return new observations. History requires an adjacent same-origin entry.
- tab.screenshot() attaches a formal image and returns metadata. tab.pointer({action,imageRef,from,to}) clicks or drags using that image. tab.dialogs() returns {dialogs:[{dialogRef,type}]}. tab.dialog(dialogRef,response) accepts "accept" or "dismiss". Check dialogOpened after each action.
- browser.observePages([{url,observe,expect?}]) takes a nonempty list of known HTTP(S) URLs; no cumulative text-page count cap. Use "text", "screenshot" or "both". expect may contain finalUrl (defaults to url) and visibleText. Up to four images per model result. Continue observations in another cell, without replaying inputs. A stopped item blocks further page actions in this cell. Return the report or hand off for manual action. Historical observations carry no live element refs.
- return value keeps control unless verification requires automatic handoff. browser.handoff({result,reason,tabId}) releases for a human step or requested pause; reason and target are optional. The reason is descriptive, not an authorization. An explicit target must be a known tab; default release retains the original task group. browser.finish({result}) releases on completion. A direct JSON value without a result field is also returned as data. Reacquiring a released tab requires a new observation. Never replay an unresolved effect.

## Read a changing list

Use the visible heading and row structure from the requested page. Take a fresh view after each scroll. Keep the previous evidence separately because element refs expire. Stop if the page changes identity, presents a verification step or no longer makes progress. Return only the requested rows, identifying duplicates by a stable link or exact title rather than position.

    const view = await tab.snapshot()
    const lines = view.text.split("\n").map(line => line.trim()).filter(Boolean)
    const heading = lines.indexOf(expectedHeading)
    const result = {url:view.url, headingFound:heading >= 0, truncated:view.truncated,
      excerpt:heading < 0 ? [] : lines.slice(heading, heading + 12)}
    if (view.userAction) return await browser.handoff({result})
    return result

This is a bounded observation. Inspect the excerpt before extracting rows. A missing heading in a truncated view does not prove the list is empty.

## Fill and verify one field

Use an exact label from a current observation of the correct tab. A successful fill does not submit the form. Do not use this workflow for credentials or challenges.

    const view = await tab.snapshot({expectUrl:formUrl})
    if (view.userAction) return await browser.handoff({result:{url:view.url,reason:view.userAction}})
    const matches = view.elements.filter(e => e.role === "textbox" && e.name === fieldLabel)
    if (matches.length !== 1) return {unresolved:true}
    const filled = await tab.fill(matches[0].ref, requestedText)
    if (filled?.dialogOpened) return {dialogs:(await tab.dialogs()).dialogs}
    const after = await tab.snapshot({expectUrl:formUrl})
    if (after.userAction) return await browser.handoff({result:{url:after.url,reason:after.userAction}})
    return {url:after.url, validationVisible:after.text.includes(validationLabel)}

Check both the field state and any validation message. If the form cannot be verified, report that limitation. Only submit when authorized, then check the application's confirmation or receipt.
