import type { AppRouter } from "@insuredesk/api";
import type { inferRouterOutputs } from "@trpc/server";
import { Search } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/lib/toast";
import { trpc } from "@/lib/trpc";
import { useLinePagination } from "./LinePagination";

type Api = inferRouterOutputs<AppRouter>["callLoss"];
type Line = Api["listLines"][number];
const names = { shenghua: "盛华", chunke: "春客" };
type Site = keyof typeof names;
const sites = ["shenghua", "chunke"] as const;

export function matchesLine(line: Line, term: string) {
  return (
    line.calledNumberRaw.includes(term) ||
    line.calledNumberDisplay.includes(term.replace(/^0086/, "") || term) ||
    line.skillGroups.some((group) => group.toLowerCase().includes(term))
  );
}

export function LineCount({ total }: { total: number | undefined }) {
  return (
    <span className="ml-2 inline-flex items-center rounded-full bg-zinc-100 px-2.5 py-1 align-middle text-xs font-medium tabular-nums text-zinc-700">
      {total === undefined ? "—" : total + " 条"}
    </span>
  );
}

function SiteChoice({
  value,
  onChange,
  disabled,
  label,
}: {
  value: Site;
  onChange: (s: Site) => void;
  disabled: boolean;
  label: string;
}) {
  return (
    <fieldset
      aria-label={label}
      className="inline-flex gap-0.5 rounded-full border bg-zinc-100 p-0.5"
    >
      {sites.map((s) => (
        <button
          key={s}
          type="button"
          disabled={disabled}
          aria-pressed={s === value}
          onClick={() => {
            if (s !== value) onChange(s);
          }}
          className="rounded-full px-4 py-1.5 text-xs font-medium text-zinc-600 hover:text-zinc-950 aria-pressed:bg-zinc-950 aria-pressed:text-white disabled:opacity-60"
        >
          {names[s]}
        </button>
      ))}
    </fieldset>
  );
}

export function Skills({ line }: { line: Line }) {
  return (
    <span className="flex flex-wrap gap-1">
      {line.skillGroups.length ? (
        line.skillGroups.map((g) => {
          const extra = !!line.presetSkillGroup && g !== line.presetSkillGroup;
          return (
            <span
              key={g}
              title={
                extra
                  ? "推送中出现的其他技能组"
                  : line.presetSkillGroup
                    ? "预置主技能组"
                    : undefined
              }
              className={
                extra
                  ? "rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-900 ring-1 ring-inset ring-amber-200"
                  : "rounded-md bg-zinc-100 px-2 py-1 text-xs text-zinc-600"
              }
            >
              {g}
              {extra && <span className="ml-1 text-[10px]">追加</span>}
            </span>
          );
        })
      ) : (
        <span className="text-zinc-400">—</span>
      )}
    </span>
  );
}

export function DirectedLines({
  config,
  managers,
  lines,
  loading,
  error,
  renderSwitch,
  renderCurve,
}: {
  lines: Line[] | undefined;
  loading: boolean;
  error: string | undefined;
  renderSwitch: (line: Line) => ReactNode;
  renderCurve: (line: Line) => ReactNode;
  config: Api["getConfig"];
  managers: Api["managerOptions"];
}) {
  const utils = trpc.useUtils();
  const data = lines ?? [];
  const [filter, setFilter] = useState<Site | "all">("all");
  const [query, setQuery] = useState("");
  const [picked, pick] = useState<string | null>(null);
  const [site, setSite] = useState<Site>("shenghua");
  const directed = data.filter((l): l is Line & { directedSite: Site } => !!l.directedSite);
  const [search, setSearch] = useState("");
  const keyword = search.trim().toLowerCase();
  const shown = directed.filter(
    (l) => (filter === "all" || l.directedSite === filter) && (!keyword || matchesLine(l, keyword)),
  );
  const pagination = useLinePagination(shown, "定向线路");
  const term = query.trim().toLowerCase();
  const candidates = term
    ? data.filter((l) => l.directedSite === null && matchesLine(l, term))
    : [];
  const selected = data.find((l) => l.calledNumberRaw === picked && !l.directedSite);
  const update = trpc.callLoss.setLineDirectedSite.useMutation({
    onSuccess: async (result) => {
      await utils.callLoss.listLines.invalidate();
      if (picked === result.calledNumberRaw) {
        pick(null);
        setQuery("");
        setFilter("all");
        setSearch("");
        pagination.reset();
      }
      toast.success(
        result.directedSite ? "已定向至" + names[result.directedSite] : "已恢复按比例分配",
      );
    },
    onError: (e) => toast.error(e.message),
  });
  function save(calledNumberRaw: string, directedSite: Site | null) {
    update.mutate({ calledNumberRaw, directedSite });
  }
  function account(s: Site) {
    const manager = managers.find((m) => m.id === config[`${s}ManagerId`]);
    const problem = !config[`${s}Enabled`]
      ? "职场已停用"
      : !config[`${s}ManagerId`]
        ? "未绑定账号"
        : !manager?.eligible
          ? "账号不可用"
          : null;
    return (
      <span>
        {manager?.name ?? "—"}
        {problem && <span className="ml-2 text-xs text-amber-800">{problem} · 待分配</span>}
      </span>
    );
  }
  return (
    <section
      aria-label="职场定向推送线路"
      className="min-w-0 rounded-xl border border-[#e4e4e7] bg-white p-5 text-zinc-950 sm:p-6"
    >
      <header className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold">
          职场定向推送线路
          <LineCount total={lines ? directed.length : undefined} />
        </h2>
        <div className="flex gap-1">
          {(["all", ...sites] as const).map((k) => (
            <button
              type="button"
              key={k}
              aria-pressed={filter === k}
              onClick={() => {
                setFilter(k);
                pagination.reset();
              }}
              className="rounded-full border px-3 py-1 text-xs text-zinc-600 aria-pressed:border-zinc-950 aria-pressed:bg-zinc-950 aria-pressed:text-white"
            >
              {k === "all" ? "全部定向" : names[k]} ·{" "}
              {k === "all" ? directed.length : directed.filter((l) => l.directedSite === k).length}
            </button>
          ))}
        </div>
      </header>
      <div className="mb-5 rounded-lg bg-zinc-50 p-3">
        <div className="mb-2 text-sm font-medium">添加定向线路</div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-0 flex-auto">
            <Search className="absolute left-3 top-2.5 size-4 text-zinc-400" />
            <Input
              type="search"
              aria-label="检索未定向线路"
              placeholder="输入被叫号码或技能组，检索未定向线路"
              value={query}
              disabled={update.isPending}
              onChange={(e) => {
                pick(null);
                setQuery(e.target.value);
              }}
              className="bg-white pl-9"
            />
          </div>
          <SiteChoice
            label="绑定目标职场"
            value={site}
            onChange={setSite}
            disabled={update.isPending}
          />
          <Button
            disabled={!selected || update.isPending}
            onClick={() => selected && save(selected.calledNumberRaw, site)}
          >
            确认绑定
          </Button>
        </div>
        {term && !selected && (
          <div className="mt-2 max-h-52 overflow-auto rounded-md border bg-white">
            {candidates.map((l) => (
              <button
                key={l.calledNumberRaw}
                type="button"
                disabled={update.isPending}
                className="flex w-full flex-wrap items-center gap-3 border-b px-3 py-2 text-left last:border-0 hover:bg-zinc-100"
                onClick={() => {
                  pick(l.calledNumberRaw);
                  setQuery(l.calledNumberDisplay);
                }}
              >
                <span className="font-medium tabular-nums">{l.calledNumberDisplay}</span>
                <Skills line={l} />
                {!l.enabled && <span className="text-xs text-zinc-500">线路已关闭</span>}
              </button>
            ))}
            {!candidates.length && (
              <p className="p-3 text-zinc-500">{loading ? "正在检索…" : "没有匹配的未定向线路"}</p>
            )}
          </div>
        )}
        {selected && (
          <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
            已选 {selected.calledNumberDisplay}
            <Skills line={selected} /> → {names[site]} {account(site)}
          </div>
        )}
      </div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium">已定向线路</span>
        <div className="relative">
          <Search className="absolute left-3 top-2.5 size-4 text-zinc-400" />
          <Input
            type="search"
            aria-label="搜索已定向线路"
            placeholder="按被叫号码或技能组搜索已定向线路"
            className="w-72 max-w-full pl-9"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              pagination.reset();
            }}
          />
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="overflow-x-auto">
        <table className="w-full whitespace-nowrap text-left text-sm [&_th]:pb-3 [&_th]:font-normal [&_th]:text-zinc-500 [&_td]:border-t [&_td]:py-3 [&_th]:pr-5 [&_td]:pr-5">
          <thead>
            <tr>
              {[
                "被叫号码",
                "技能组",
                "定向职场",
                "管理账号",
                "今日呼损",
                "近 30 天呼损",
                "启用",
                "操作",
              ].map((v) => (
                <th key={v}>{v}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {pagination.visible.map((l) => (
              <tr key={l.calledNumberRaw}>
                <td className="font-medium tabular-nums">
                  {l.calledNumberDisplay}
                  {!l.enabled && <span className="ml-2 text-xs text-zinc-500">已关闭</span>}
                </td>
                <td>
                  <Skills line={l} />
                </td>
                <td>
                  <SiteChoice
                    label={l.calledNumberDisplay + " 定向职场"}
                    disabled={update.isPending}
                    value={l.directedSite}
                    onChange={(s) => save(l.calledNumberRaw, s)}
                  />
                </td>
                <td>{account(l.directedSite)}</td>
                <td>{l.todayCount}</td>
                <td>{l.last30DaysCount}</td>
                <td>{renderSwitch(l)}</td>
                <td>
                  <div className="flex items-center gap-2">
                    {renderCurve(l)}
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={update.isPending}
                      onClick={() => save(l.calledNumberRaw, null)}
                    >
                      移出定向
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pagination.controls}
      {!shown.length && !error && (
        <p className="border-t py-6 text-center text-zinc-500">
          {loading ? "正在加载…" : keyword ? "暂无匹配的定向线路" : "暂无定向线路"}
        </p>
      )}
      <p className="mt-3 rounded-md bg-zinc-50 p-3 text-xs leading-5 text-zinc-600">
        定向优先于比例分配，不消耗公共比例配额。目标职场停用、未绑定或账号失效时，工单进入待分配池，不转投其他职场。仅影响后续新单，已有未完结工单仍在原单提醒。
      </p>
    </section>
  );
}
