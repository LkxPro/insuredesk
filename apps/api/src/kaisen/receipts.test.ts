import { expect, it } from "vitest";
import { commentFiles, trustedFile } from "./comments.ts";
import { matchReceipts, type Receipt } from "./receipts.ts";
import { bankName, ksBizRef } from "./sheets.ts";

const id = "1ab244af-c3bb-4545-8fe8-235555557847";
const r = { id, ticketId: "a", name: "测试甲", account: "0000000000001234", cents: 123 };
const card: Receipt = {
  date: "",
  payerAccount: "",
  payerName: "",
  payeeAccount: r.account,
  payeeName: r.name,
  payeeBank: "",
  amount: "1.23",
  summary: "",
  bizRef: "",
  receiptNo: "receipt",
  txFlow: "",
  image: "",
};
const b = { ...r, id: "2" + id.slice(1), ticketId: "b" };
it("参考号、完整银行名和白名单", () => {
  expect(ksBizRef(id)).toBe("KS1AB244AFC3BB45458FE82355");
  expect(bankName("招商银行", "招行深圳支行")).toBe("招商银行深圳支行");
  expect(bankName("招商银行", "深圳支行")).toBe("招商银行深圳支行");
  expect(trustedFile("https://x.feishucdn.com/f", "*.feishucdn.com").hostname).toBe(
    "x.feishucdn.com",
  );
  for (const url of [
    "http://x.feishu.cn/x",
    "https://evilfeishu.cn/a",
    "https://x.feishu.cn.evil.org",
    "https://a@x.feishu.cn",
  ])
    expect(() => trustedFile(url, "*.feishu.cn")).toThrow();
});
it("仅批内精确单笔或同卡全额合笔，歧义和漏单不写入", () => {
  const level = (c: Receipt, rows: (typeof r)[]) => matchReceipts([c], rows).matches[0]?.level;
  expect(level({ ...card, bizRef: ksBizRef(id) }, [r, b])).toBe("L1");
  expect(level({ ...card, bizRef: ksBizRef(b.id) }, [r])).toBe("unmatched");
  expect(level(card, [r])).toBe("L2");
  expect(level(card, [r, b])).toBe("unmatched");
  expect(level({ ...card, amount: "2.46" }, [r, b])).toBe("L4");
  expect(level({ ...card, amount: "2.46" }, [r, { ...b, account: "other" }])).toBe("unmatched");
  expect(matchReceipts([card, { ...card, receiptNo: "second" }], [r]).unmatchedTransfers).toEqual([
    r.id,
  ]);
  for (const change of [{ payeeName: "另一个人" }, { payeeAccount: "wrong" }, { amount: "1.20" }])
    expect(level({ ...card, ...change, bizRef: ksBizRef(id) }, [r])).toBe("unmatched");
});

it("兼容顶层和评论正文附件，过滤删除与异常正文", () => {
  const files = [{ name: "legacy.pdf", url: "https://example.invalid/a" }];
  const nested = { title: "回单.pdf", key: "file", url: "https://example.invalid/b" };
  const content = JSON.stringify({ files: [nested] });
  expect(commentFiles({ files, content })).toEqual([...files, nested]);
  expect(commentFiles({ files, content: "bad" })).toEqual(files);
  expect(commentFiles({ content: "null" })).toEqual([]);
  expect(commentFiles({ content, files, is_delete: 1 })).toEqual([]);
});
