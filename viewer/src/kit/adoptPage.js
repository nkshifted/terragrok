/**
 * Puts one of the explorer's pages into the page that is open, so that a game's own page needs no copy
 * of its markup. Its scripts stay behind: the game loads the code when the elements are there.
 */
import { EXPLORER_PAGES } from '../pages.js';

/** The markup with each link to one of the explorer's own pages leading to the game's instead. */
function relink(markup, pages) {
  return markup.replace(/(\shref=(["']))([^"'?#]*)(?=[?#]|\2)/g, (link, start, quote, path) => {
    const page = Object.keys(EXPLORER_PAGES).find((name) => EXPLORER_PAGES[name] === path);
    return page ? start + pages[page] : link;
  });
}

/**
 * What is taken from a page's HTML. Pure: runs under node.
 * @param {{ground: string, map: string}} pages  where links to the explorer's two pages are to lead
 * @returns {{styles: string[], body: string, bodyClass: string}}  the text of the head's <style>s, the
 *          body's markup without its scripts, and the body's class
 */
export function splitPage(html, pages) {
  // Comments first: a tag written in one is not a tag
  const bare = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<script\b[\s\S]*?<\/script\s*>/gi, '');
  const [, head, attributes, body] = bare.match(/^([\s\S]*?)<body\b([^>]*)>([\s\S]*?)(?:<\/body\s*>|$)/i) ?? [];
  if (body === undefined) throw new Error('the page has no body');
  return {
    styles: [...head.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)].map((m) => m[1]),
    body: relink(body, pages),
    bodyClass: attributes.match(/(?:^|\s)class=(["'])(.*?)\1/i)?.[2] ?? '',
  };
}

/** Puts the page at `url` into `doc`, ahead of what is there. Rejects, naming `url`, if it cannot. */
export async function adoptPage(url, pages, doc = document) {
  let page;
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    page = splitPage(await response.text(), pages);
  } catch (err) {
    throw new Error(`${url} could not be used: ${err.message}`, { cause: err });
  }
  for (const text of page.styles) {
    const style = doc.createElement('style');
    style.textContent = text;
    doc.head.append(style);
  }
  doc.body.classList.add(...page.bodyClass.split(/\s+/).filter(Boolean));
  doc.body.insertAdjacentHTML('afterbegin', page.body);
}
