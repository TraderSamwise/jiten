import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";

import type { SharedArticle } from "@/lib/share-extension/article-link";
import { pageScript } from "@/lib/share-extension/page-script";

const LIMIT_MS = 30_000;

/** The app would show what a page says with these, above itself. */
const SILENT = "window.alert = window.confirm = window.prompt = () => null; true;";
/**
 * Reads the page once it is whole, and says so with `mark`, which no frame and no message of the
 * page has. Some pages get their text only after that, so a short one is read until it stays as it
 * is, and an empty one for 20 seconds.
 */
const readWith = (mark: string) => `
if (!window["${mark}"]) {
  window["${mark}"] = true;
  ${pageScript}
  let best = { content: "" };
  let before = -1;
  let tries = 0;
  const look = () => ExtensionPreprocessingJS.run({
    completionFunction(found) {
      if (found.content.length > best.content.length) best = found;
      const length = best.content.trim().length;
      tries += 1;
      const isWhole =
        length >= 500 ||
        (length >= 100 && length === before) ||
        (length > 0 && tries >= 5) ||
        tries >= 20;
      before = length;
      if (isWhole) window.ReactNativeWebView.postMessage(JSON.stringify({ mark: "${mark}", best }));
      else setTimeout(look, 1000);
    },
  });
  const start = () => (document.readyState === "complete" ? look() : setTimeout(start, 200));
  start();
}
true;`;

interface PageReaderProps {
  address: string;
  onRead: (article: SharedArticle) => void;
  onFail: () => void;
}

export function PageReader({ address, onRead, onFail }: PageReaderProps) {
  const webView = useRef<WebView>(null);

  useEffect(() => {
    const timer = setTimeout(onFail, LIMIT_MS);
    return () => clearTimeout(timer);
  }, []);

  const [mark] = useState(() => `jiten${Math.random().toString(36).slice(2)}`);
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
        onShouldStartLoadWithRequest={({ url }) => /^(https?|about|data|blob):/i.test(url)}
        // Nothing of the visit stays, and it is as if nobody had been there before.
        incognito
        setSupportMultipleWindows={false}
        mediaPlaybackRequiresUserAction
        allowsInlineMediaPlayback
        mediaCapturePermissionGrantType="deny"
        injectedJavaScriptBeforeContentLoaded={SILENT}
        injectedJavaScriptBeforeContentLoadedForMainFrameOnly={false}
        // Also as a page changes its address by itself, which can be long before it is whole.
        onLoad={() => webView.current?.injectJavaScript(readWith(mark))}
        onMessage={hear}
        onError={onFail}
        onHttpError={onFail}
        onContentProcessDidTerminate={onFail}
        onRenderProcessGone={onFail}
      />
    </View>
  );
}
