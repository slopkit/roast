import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const { browserName, shareableAddress } = await import(
  fileURLToPath(new URL("../../toolbar/page-view.js", import.meta.url))
);

test("the address goes along without what could let somebody else in", () => {
  const cleaned = (href: string) => shareableAddress({ href });
  assert.equal(
    cleaned("https://ada:pw@shop.example/cart?resetToken=abc&api_key=1&color=red"),
    "https://shop.example/cart?color=red",
  );
  assert.equal(cleaned("https://shop.example/docs#prices"), "https://shop.example/docs#prices");
  assert.equal(cleaned("https://shop.example/#access_token=abc"), "https://shop.example/");
  assert.equal(cleaned("https://shop.example/#slopkit-roast=eyJ0b2tlbiI6Ing"), "https://shop.example/");
});

test("a browser is named shortly", () => {
  const chrome = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36";
  assert.equal(browserName(chrome), "Chrome 146 on Linux");
  assert.equal(browserName(`${chrome} Edg/146.0.0.0`), "Edge 146 on Linux");
  assert.equal(
    browserName("Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1"),
    "Safari 19 on iOS",
  );
  assert.equal(browserName("curl/8"), "an unknown browser");
});
