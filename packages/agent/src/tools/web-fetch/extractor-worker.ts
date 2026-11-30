import { Readability } from '@mozilla/readability';
import { JSDOM, VirtualConsole } from 'jsdom';
import TurndownService from 'turndown';
import { workerChannel } from '../../platform/process/worker-channel';

workerChannel.receive<{ html: string; url: string }>(({ data }) => {
  let dom: JSDOM | undefined;
  try {
    // Passive parsing: no runScripts/resources options and no subresource loader.
    dom = new JSDOM(data.html, { url: data.url, virtualConsole: new VirtualConsole() });
    const article = new Readability(dom.window.document).parse();
    if (!article?.content) {
      workerChannel.postMessage({ error: 'web_content_unavailable' });
      return;
    }
    workerChannel.postMessage({
      title: article.title ?? '',
      content: new TurndownService().turndown(article.content),
    });
  } catch {
    workerChannel.postMessage({ error: 'web_content_unavailable' });
  } finally {
    dom?.window.close();
  }
});
