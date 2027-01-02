import React, { useEffect, useRef } from "react";
import { StyleSheet, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";

import type { SharedArticle } from "@/lib/share-extension/article-link";
import { pageScript } from "@/lib/share-extension/page-script";

const LIMIT_MS = 30_000;

/** The app would show what a page says with these, above itself. */
const SILENT = "window.alert = window.confirm = window.prompt = () => null; true;";
/** Some pages get their text only after they have loaded, so a short one is read until it stays as it is. */
const READ = `${pageScript}
(() => {
  let best = { content: "" };
  let before = -1;
  let tries = 5;
  const look = () => ExtensionPreprocessingJS.run({
    completionFunction(found) {
      if (found.content.length > best.content.length) best = found;
      const length = best.content.trim().length;
      const isWhole = length >= 500 || (length >= 100 && length === before);
      before = length;
      if (!isWhole && --tries > 0) setTimeout(look, 1000);
      else window.ReactNativeWebView.postMessage(JSON.stringify(best));
    },
  });
  look();
})();
true;`;

interface PageReaderProps {
  address: string;
  onRead: (article: SharedArticle) => void;
  onFail: () => void;
}

export function PageReader({ address, onRead, onFail }: PageReaderProps) {
  const webView = useRef<WebView>(null);
  const isDone = useRef(false);
  const end = (tell: () => void) => {
    if (isDone.current) return;
    isDone.current = true;
    tell();
  };
  const fail = () => end(onFail);

  useEffect(() => {
    const timer = setTimeout(fail, LIMIT_MS);
    return () => clearTimeout(timer);
  }, []);

  function hear({ nativeEvent: { data, url } }: WebViewMessageEvent) {
    let found: SharedArticle | null = null;
    try {
      found = JSON.parse(data);
    } catch {
      // The page can send something too.
    }
    // The address is not the page's to say.
    if (found && typeof found === "object") end(() => onRead({ ...found, url }));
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
        // iOS lets the app load nothing by plain http.
        source={{ uri: address.replace(/^http:/i, "https:") }}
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
        onLoad={() => webView.current?.injectJavaScript(READ)}
        onMessage={hear}
        onError={fail}
        onHttpError={fail}
        onContentProcessDidTerminate={fail}
        onRenderProcessGone={fail}
      />
    </View>
  );
}
