import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";

import { MOST_CHARACTERS, type SharedArticle } from "@/lib/share-extension/article-link";
import { pageScript } from "@/lib/share-extension/page-script";
import { isNearby } from "@/lib/web-address";

const LIMIT_MS = 30_000;
/**
 * One picture or advert that hangs keeps a page from ever being whole. So from the first on a long
 * text is enough once all of the page has come but for these, and from the last on any text. The
 * script is put in at each, as the page itself can come late.
 */
const PATIENCE_MS = [10_000, 15_000, 20_000];

/**
 * Reads the page once it is whole, and says so with `mark`, which no frame and no message of the page
 * has. Some pages get their text only after that, so a short one is read until it stays as it is, and
 * an empty one for 20 seconds. `patience` is the last of `PATIENCE_MS` that is over, or -1.
 */
const readWith = (mark: string, patience: number) => `
if (!window["${mark}"]) {
  ${pageScript}
  let patience = -1;
  let best = { content: "" };
  let before = -1;
  let tries = 0;
  const isEnough = (length, isWhole) => {
    if (length >= 500) return true;
    if (!isWhole) return length > 0 && patience === ${PATIENCE_MS.length - 1};
    tries += 1;
    const stays = length === before;
    before = length;
    return (length >= 100 && stays) || (length > 0 && tries >= 5) || tries >= 20;
  };
  const look = () => {
    const isWhole = document.readyState === "complete";
    // Never while the text itself is still coming, or a script of the page that may write it: half
    // of it, or what stands there meanwhile, would pass for all. This event waits for both.
    const isParsed =
      patience >= 0 &&
      performance.timing.domContentLoadedEventStart > 0 &&
      document.readyState !== "loading"; // Again, if the page writes itself anew.
    if (!document.body || !(isWhole || isParsed)) return setTimeout(look, 200);
    ExtensionPreprocessingJS.run({
      completionFunction(found) {
        if (found.content.length > best.content.length) best = found;
        if (!isEnough(best.content.trim().length, isWhole)) setTimeout(look, 1000);
        else {
          // One more than is kept, so that the app sees that there was more.
          best.content = best.content.slice(0, ${MOST_CHARACTERS + 1});
          window.ReactNativeWebView.postMessage(JSON.stringify({ mark: "${mark}", best }));
        }
      },
    });
  };
  window["${mark}"] = (now) => {
    patience = Math.max(patience, now);
  };
  look();
}
window["${mark}"](${patience});
true;`;

interface PageReaderProps {
  address: string;
  onRead: (article: SharedArticle) => void;
  onFail: () => void;
}

export function PageReader({ address, onRead, onFail }: PageReaderProps) {
  const webView = useRef<WebView>(null);

  const [mark] = useState(() => `jiten${Math.random().toString(36).slice(2)}`);
  const read = (patience: number) => webView.current?.injectJavaScript(readWith(mark, patience));
  useEffect(() => {
    const timers = PATIENCE_MS.map((ms, i) => setTimeout(() => read(i), ms));
    timers.push(setTimeout(onFail, LIMIT_MS));
    return () => timers.forEach(clearTimeout);
  }, []);

  function hear({ nativeEvent: { data, url } }: WebViewMessageEvent) {
    // The page and its frames can send something too, and anything.
    if (!data.includes(mark)) return;
    let best: SharedArticle | undefined;
    try {
      best = JSON.parse(data).best;
    } catch {
      return;
    }
    if (typeof best?.content !== "string") return;
    // The address is not the page's to say.
    onRead({ ...best, url });
  }

  function mayLoad({ url, isTopFrame }: { url: string; isTopFrame: boolean }) {
    if (isNearby(url)) {
      if (isTopFrame) onFail();
      return false;
    }
    return /^(https?|about|data|blob):/i.test(url);
  }

  return (
    <View
      // As large as the window: a page hides its text from a small one, and is read as it is shown.
      style={[StyleSheet.absoluteFill, { opacity: 0 }]}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <WebView
        ref={webView}
        source={{ uri: address }}
        // What is not on this list, iOS would open in another app.
        originWhitelist={["*"]}
        onShouldStartLoadWithRequest={mayLoad}
        // Nothing of the visit stays, and it is as if nobody had been there before.
        incognito
        setSupportMultipleWindows={false}
        mediaPlaybackRequiresUserAction
        allowsInlineMediaPlayback
        mediaCapturePermissionGrantType="deny"
        // Also as a page changes its address by itself, which can be long before it is whole.
        onLoad={() => read(-1)}
        onMessage={hear}
        onError={onFail}
        onHttpError={onFail}
        onContentProcessDidTerminate={onFail}
        onRenderProcessGone={onFail}
      />
    </View>
  );
}
