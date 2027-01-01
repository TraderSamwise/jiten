import { expect, it } from "vitest";
import { siteOf, webAddress } from "./web-address";

it.each(["https://example.com/a?b=1", "http://example.com/", "HTTPS://example.com/"])(
  "takes %s",
  (address) => expect(webAddress(address)).toBe(address),
);

it.each([
  "javascript:alert(1)",
  " JavaScript:alert(1)",
  "java\nscript:alert(1)",
  "data:text/html,x",
  "file:///etc/hosts",
  "jiten://import-article",
  "tel:110",
  "//example.com/a",
  "example.com",
  "",
  null,
  undefined,
])("does not take %j", (address) => {
  expect(webAddress(address)).toBeNull();
  expect(siteOf(address)).toBeNull();
});

it("names the site without www", () => {
  expect(siteOf("https://www.example.com:8080/a")).toBe("example.com");
});
