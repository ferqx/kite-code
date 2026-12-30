/** Wait for the ordinary composer and handle only the known fixture's onboarding choices. */
export async function openMcpComposer(
  current: () => Promise<{ fresh: boolean; text: string }>,
  key: (value: string) => Promise<void>,
) {
  const end = Date.now() + 10000;
  let selected = false;
  let trusted = false;
  for (;;) {
    const { fresh, text } = await current();
    if (
      fresh &&
      text.includes('New Run >') &&
      !text.includes(' · Loading') &&
      !text.includes(' · Stale')
    )
      return;
    if (fresh && !trusted && text.includes('Open this workspace?')) {
      if (text.includes('› Exit Kite Code')) await key('\x1b[A');
      if (text.includes('› Trust this workspace and continue')) {
        await key('\r');
        trusted = true;
      }
    }
    if (
      fresh &&
      !selected &&
      text.includes('Choose an existing model') &&
      text.includes('› forbidden')
    ) {
      await key('\r');
      selected = true;
    }
    if (Date.now() > end) throw Error(`owned_mcp_startup_deadline:${text.slice(-1000)}`);
    await Bun.sleep(50);
  }
}

/** A pending menu refresh may replace the selected row after a navigation key. */
export async function waitForMcpDirectory(
  current: () => Promise<{ fresh: boolean; text: string }>,
) {
  const end = Date.now() + 10000;
  for (;;) {
    const { fresh, text } = await current();
    if (
      fresh &&
      text.includes('❯ Project sources') &&
      (text.includes('Server list ready') ||
        text.includes('Server list unknown; refresh to verify'))
    )
      return;
    if (Date.now() > end) throw Error(`owned_mcp_directory_deadline:${text.slice(-1000)}`);
    await Bun.sleep(50);
  }
}
