import assert from "node:assert/strict";
import test from "node:test";
import { isAppError } from "@zhizhang/core/errors";
import { compactPremise } from "../../../apps/desktop/src/main/services/targets.js";
import {
  assertPublicEndpoint,
  decodeSourceBytes,
  extractReadableText,
} from "../../../apps/desktop/src/network.js";

test("decodeSourceBytes 正确解码 UTF-8 与 GBK/GB18030 字节流", () => {
  const utf8 = Buffer.from("县城菜市场的账本记录", "utf8");
  assert.equal(decodeSourceBytes(utf8, "text/html; charset=utf-8"), "县城菜市场的账本记录");

  const gbkBytes = Buffer.from([0xc4, 0xe3, 0xba, 0xc3]);
  assert.equal(decodeSourceBytes(gbkBytes, "text/html; charset=gb2312"), "你好");
  assert.equal(decodeSourceBytes(gbkBytes, "text/html"), "你好");
});

test("extractReadableText 剔除导航与脚本噪音并保留段落换行与 HTML 实体", () => {
  const html = `
    <html>
      <head><style>.nav{display:none}</style><script>alert("noise")</script></head>
      <body>
        <nav><a href="/">首页</a></nav>
        <article>
          <h1>菜场三笔账</h1>
          <p>第一段&ldquo;成本&rdquo;核算&amp;对比。</p>
          <p>第二段换行<br/>继续说明&#65;。</p>
        </article>
        <footer>版权声明</footer>
      </body>
    </html>
  `;
  assert.equal(
    extractReadableText(html),
    "菜场三笔账\n第一段“成本”核算&对比。\n第二段换行\n继续说明A。",
  );
});

test("assertPublicEndpoint 屏蔽全量内网、回环、Teredo/ORCHID/IPv4兼容/mapped 与 TEST-NET 地址，放行公网", async () => {
  const blocked = [
    "http://127.0.0.1:11434/v1",
    "http://localhost:8080/v1",
    "http://10.0.0.5/v1",
    "http://172.16.0.9/v1",
    "http://192.168.1.20/v1",
    "http://169.254.169.254/latest/meta-data/",
    "http://192.0.2.1/v1",
    "http://198.51.100.1/v1",
    "http://203.0.113.1/v1",
    "http://[::1]:11434/v1",
    "http://[::127.0.0.1]/v1",
    "http://[::ffff:127.0.0.1]/v1",
    "http://[::ffff:169.254.169.254]/latest/meta-data",
    "http://[fe80::1]/v1",
    "http://[2001:0000:4136:e378:8000:63bf:3fff:fdd2]/",
    "http://[2001:0000::1]/v1",
    "http://[2001:0020::1]/v1",
    "file:///etc/passwd",
    "https://user:pass@api.example.com/v1",
  ];
  for (const url of blocked) {
    await assert.rejects(
      () => assertPublicEndpoint(url),
      (err) => isAppError(err, "input.invalid"),
      `Expected SSRF block for ${url}`,
    );
  }
  await assertPublicEndpoint("https://93.184.216.34/v1");
  await assertPublicEndpoint("https://[2606:4700:4700::1111]/v1");
  const publicV4Mapped = await assertPublicEndpoint("https://[::ffff:8.8.8.8]/v1");
  assert.equal(publicV4Mapped.address, "::ffff:808:808");
});

test("compactPremise strips frontmatter, markdown syntax, heading labels, and truncates safely by code points", () => {
  assert.equal(compactPremise(undefined), undefined);
  assert.equal(compactPremise("   \n---\n"), undefined);
  assert.equal(
    compactPremise(
      "---\ntitle: 测试\n---\n# 作品简介\n\n> **青崖镇**药铺掌柜[沈砚](http://example.com)守着一口古井。\n- 悬疑志怪",
    ),
    "青崖镇药铺掌柜沈砚守着一口古井。 悬疑志怪",
  );
  const longEmoji = "🏮".repeat(130);
  const truncated = compactPremise(longEmoji);
  assert.ok(truncated);
  assert.equal(Array.from(truncated).length, 120);
  assert.equal(truncated.endsWith("…"), true);
});
