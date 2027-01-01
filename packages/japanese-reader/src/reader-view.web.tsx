import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from "react";
import { StyleSheet, View } from "react-native";

import type { ReaderViewProps, ReaderViewRef } from "./types";

/** `ReactNativeWebView.postMessage` tells the app, and what the content policy refuses here is heard there too. */
const SHIM =
  "window.ReactNativeWebView={postMessage:function(d){window.parent.postMessage(d,'*')}};" +
  "document.addEventListener('securitypolicyviolation',function(e){window.parent.document.dispatchEvent(new SecurityPolicyViolationEvent(e.type,e))})";

/** Web implementation: renders reader HTML in an iframe, with the shim before anything else. */
export const ReaderView = forwardRef<ReaderViewRef, ReaderViewProps>(({ html, onMessage }, ref) => {
  const iframeRef = useRef<HTMLIFrameElement>(null);

  const shimmedHtml = html.replace("<head>", `<head><script>${SHIM}</script>`);

  useImperativeHandle(ref, () => ({
    postMessage: (data: string) => {
      iframeRef.current?.contentWindow?.postMessage(data, "*");
    },
    focus: () => {
      iframeRef.current?.focus();
    },
  }));

  const handleMessage = useCallback(
    (event: MessageEvent) => {
      // Only accept messages from our iframe
      if (event.source !== iframeRef.current?.contentWindow) return;
      if (typeof event.data === "string") {
        onMessage(event.data);
      }
    },
    [onMessage],
  );

  useEffect(() => {
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [handleMessage]);

  return (
    <View style={styles.container}>
      <iframe
        ref={iframeRef}
        title="Book"
        srcDoc={shimmedHtml}
        style={styles.iframe as any}
        sandbox="allow-scripts allow-same-origin"
      />
    </View>
  );
});

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  iframe: {
    width: "100%",
    height: "100%",
    border: "none",
  } as any,
});
