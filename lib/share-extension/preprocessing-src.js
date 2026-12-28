import { Readability } from "@mozilla/readability";
import { webPageToText } from "../../packages/japanese-reader-core/src/html-text";

/** Not `textContent`, which runs lines together and readings on from their words. */
function textOf(element) {
  for (const child of element.querySelectorAll("*")) {
    for (const { name } of [...child.attributes]) child.removeAttribute(name);
  }
  return webPageToText(element.innerHTML);
}

/** A copy of the page, with a <br> for each line break in the source that the page shows as one. */
function copyWithLines() {
  const copy = document.cloneNode(true);
  const shown = document.createTreeWalker(document, NodeFilter.SHOW_TEXT);
  const copied = copy.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
  const broken = [];
  while (shown.nextNode() && copied.nextNode()) {
    if (!shown.currentNode.data.includes("\n")) continue;
    const { whiteSpace } = getComputedStyle(shown.currentNode.parentElement);
    if (/pre|break-spaces/.test(whiteSpace)) broken.push(copied.currentNode);
  }
  for (const text of broken) {
    const lines = copy.createDocumentFragment();
    // One at a time: a call takes only so many arguments.
    text.data.split("\n").forEach((line, i) => {
      if (i) lines.append(copy.createElement("br"));
      lines.append(line);
    });
    text.replaceWith(lines);
  }
  return copy;
}

class ShareExtensionPreprocessor {
  run(args) {
    try {
      const doc = copyWithLines();
      const article = new Readability(doc, { serializer: (element) => element }).parse();
      // Grab og:image for article thumbnail
      const ogImage =
        document.querySelector('meta[property="og:image"]')?.getAttribute("content") ||
        document.querySelector('meta[name="og:image"]')?.getAttribute("content") ||
        "";

      if (article) {
        args.completionFunction({
          title: article.title || document.title || "",
          content: textOf(article.content),
          url: document.URL || "",
          byline: article.byline || "",
          excerpt: article.excerpt || "",
          imageUrl: ogImage,
        });
      } else {
        // Readability returned null — fall back to body text
        args.completionFunction({
          title: document.title || "",
          content: document.body.innerText || "",
          url: document.URL || "",
          byline: "",
          excerpt: "",
          imageUrl: ogImage,
        });
      }
    } catch (e) {
      // Readability threw — fall back to body text
      const fallbackOg =
        document.querySelector('meta[property="og:image"]')?.getAttribute("content") || "";
      args.completionFunction({
        title: document.title || "",
        content: document.body.innerText || "",
        url: document.URL || "",
        byline: "",
        excerpt: "",
        imageUrl: fallbackOg,
      });
    }
  }
}

// Must be a global for iOS Share Extension
globalThis.ExtensionPreprocessingJS = new ShareExtensionPreprocessor();
