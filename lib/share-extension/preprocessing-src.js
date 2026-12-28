import { Readability } from "@mozilla/readability";
import { webPageToText } from "../../packages/japanese-reader-core/src/html-text";

/** Not `textContent`, which runs lines together and readings on from their words. */
function textOf(element) {
  for (const child of element.querySelectorAll("*")) {
    for (const { name } of [...child.attributes]) child.removeAttribute(name);
  }
  return webPageToText(element.innerHTML);
}

class ShareExtensionPreprocessor {
  run(args) {
    try {
      const doc = document.cloneNode(true);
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
