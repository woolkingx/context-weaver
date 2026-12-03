---
tags: [handbook, api, contract]
description: "API 的 target.method(payload) 語義、已採用命名與退役邊界。"
version: 10
---

# API

## 目的與狀態

Context Weaver 的 API 讓 agent 查清楚專案中的物件、方法、輸入輸出與關係，並取得可追溯的來源證據。CLI 是這些能力的入口；method 名稱應讓呼叫者直接理解操作的對象、方向與結果。

Owner 已以「act -> verify」核准命名表、call/dep 分向、詞彙分數能力退役及 graph 身分／路徑修正。下表是本次採用的目標契約；實作與驗收進度另記於 [[docs/report/report-api-rename-verification-20261027]]，文件不代替 runtime 證據。公開機器定義仍只有 `src/api/tools.schema.json`，本章不是第二份 catalog。

## Target、method 與 payload

一個呼叫的形狀是 `target.method(payload)`：

| 部分 | 意義 | 需要回答的問題 |
| --- | --- | --- |
| Target | 被呼叫的領域物件或 capability；擁有其狀態與責任 | 這是誰的能力？操作作用在哪個對象？ |
| Method | 對該 target 執行的具體行為 | 要取得、讀取、搜尋、追蹤或變更什麼？ |
| Payload | 該行為接收的單一輸入值；帶目標身分、範圍與必要條件 | 對哪個實體、在哪個範圍、帶哪些輸入執行？ |

回傳值還須讓 caller 理解取得了什麼、來自哪個來源、有哪些邊界或缺失。API 不能只列出 method 名稱而省略 payload 與資料去向。物件已持有的檔案、連線或 session 狀態，也須由 owning contract 說明，不能從無參數呼叫誤判為無資料依賴。

## Call worktree 與 root 預設

Owner 修正 root 語義：預設是 `call.worktree.cwd`，不是缺值錯誤。呼叫先由 Worktree domain class 偵測所屬 worktree；從 worktree 子目錄呼叫時，預設仍是該 worktree 根目錄。一般 Git repository 與 linked worktree 都依 Git 識別，不由安裝位置或固定 master 目錄猜測。非 Git、且無候選 worktree 的目錄保留呼叫 cwd。

`--root` 是選擇覆寫；省略、單獨出現時依序從呼叫 `cwd` 或目標路徑（`--seed` / `--path` / `symbol` / `from`）自動推斷工作樹，若傳入檔案路徑則自動退回其所在目錄；有效值以呼叫的原始 cwd 解析相對路徑，並在回報附上 `root` 與 `rootNote` 說明推斷來源。Worktree domain class 擁有偵測、候選清單與 root 解析（`resolveInvocation`）；CLI 只投影選擇，詳 [[handbook/modules]]。

若呼叫位置不屬於單一 worktree，但下層有多個候選且目標路徑無法唯一歸屬其中之一，返回 `WorktreeList`，不自選 master、不執行原命令 owner，也不把需要選擇當作錯誤。清單給出候選 cwd、選擇狀態與可用的 `--root` 下一步；沒有候選的 bare repository 也返回空清單與建立或指定 worktree 的方向。真正的偵測失敗才返回結構化錯誤，包含穩定原因分類、作用範圍與恢復指引；不能只回報錯，也不能偷偷換 root。七個 API target、20 methods（含 `cache.gc`）與 RPC2 envelope 不因此新增 worktree method。

## JSON-RPC 2.0 契約與分階段遷移

Schema 與 consumer 階段已交付；Owner 接著指定「不需要考量相容, 抽象. 只用最直接的 domain class + rpc2 messages」，並以 go 核准直接執行階段。既有 CliApplication 驗證 RPC2 message 後直接呼叫現有 domain class.method(params)，不新增 executor、adapter hierarchy、runtime framework 或相容路徑。19 個名稱、params/defaults 與 domain Result 意義不變；CLI 外層輸出改為 RPC2，MCP 另案。Runtime 完成與驗收證據由執行紀錄提供，這份契約不自行證明完成。

呼叫以 `jsonrpc: "2.0"`、`method: "target.method"`、`params: payload` 與可省略的 `id` 表達。已定義 API 使用 by-name object params；有必要欄位的 method 必須提供 params，其餘可省略。Request 的 id 採 JSON-RPC 基礎型別 string/number/null，缺少 id 是 notification，不能回應；MCP 更窄的 ID／metadata profile 不在此階段冒充已實作。

同一 schema 的 definitions.Request 擁有通用訊息結構；definitions.ApiRequest 透過 oneOf 引用唯一的 20 個 method definitions（包含 `cache.gc` 資料庫回收與壓縮入口）。每個 method 以 allOf 引用 Request，並定義 method const 和 params schema；description/help/usage/output/disabled 仍在該 method definition，argv/minimum/required 保留在 params，runtime 預設值則統一收斂於 `config.schema.json`（`cache.enabled`、`local`、`budget.maxHits`），不建第二份 catalog。通用 Request 允許未註冊名稱，以便未來分辨 envelope 錯誤、method not found 與 invalid params；ApiRequest 才限制公開 API set。

成功回應包含 jsonrpc/id/result；失敗回應包含 jsonrpc/id/error，result 與 error 互斥。error 有 integer code、string message 和可選 data；領域字串錯誤碼放入 data.code。result 接受任意 JSON value，output 仍為描述 metadata，不新增完整 output-schema gate。undefined 或不可編碼的 result 返回 internal error，不默默丟掉 result 或補 null。Schema 描述合法 request/response batch；runtime 負責逐項錯誤處理，不拿 root schema 或整批 ApiRequest 驗證取代 receiver。

Owner 已接續核准修正 loader 與 schema2object 的組合 schema 處理，並明確裁決：「不要另外去轉換 oneOf/allOf；可以寫在 object check 裡，要用就在內部定義，不要影響 API」。本輪保留 JSON-RPC schema 與全部19 API/payload，loader只從 ApiRequest refs讀取 method const 與原本 params，恢復既有 CLI/help/payload factories/toolActionGraph；不新增對外展開API、normalizer、MCP schema轉換層或第二份catalog。

oneOf/allOf 只由 schema2object 內部依原 schema 檢查：allOf 逐支滿足且保留 sibling constraints，oneOf 依尚未加 defaults 的資料確認唯一分支。$allOf 不再 deepMerge 或製造另一份 schema；它檢查原 conjunction 後維持原 cursor/schema 意義。內部 defaults 檢查沿原 schema/$ref 與對應loader遞迴，在副本套用後再驗證完整原 schema；缺失的 optional params 不自動建立，衝突 defaults 明確失敗，不以 branch順序覆蓋。

目前各 method 的 params 本來就是平面定義，工具端直接讀它，沒有額外展開或省略步驟。API名稱、參數、預設值、domain result 與對外schema不因內部檢查方法而改變。MCP server 仍另案。

## RPC2 執行與入口

同一 canonical ctx 入口接收 argv 或 `ctx --rpc2` 的 stdin。後者讀到 EOF 為一份 JSON document，可為單筆或 batch；不採 NDJSON、持久 session 或另一個 executable。argv 依原 metadata 形成帶 id=1 的 request，直接送同一個訊息處理方法，不做 stringify/parse 繞行。兩種入口的 stdout 都只含完整 RPC2 JSON；help string 放 result，不保留舊文字/Markdown/domain-only JSON/CliError 輸出。--json 不切換格式，-q/--quiet 只管 stderr progress。

Admission 順序為：generic Request envelope → exact own-key method → 原 named params/defaults → Worktree root → module availability → domain method。先驗 params，故缺必填欄位即 invalid params，不因多 worktree 先回清單；合法 params 得到 WorktreeList 時，作成功 result 並在 owner/source/cache mutation 前返回。所有 root 仍 optional，沒有缺值拒絕問題。Request 的 closed-envelope 約束是本產品 profile，不冒稱 JSON-RPC 禁止所有 extension members。

有效 request 依 id 的存在性配對，保留 0、空字串、null 與 number，不以 truthiness 判斷。JSON number 解析成非 finite 值時無法保真回傳，按 invalid-request 拒絕，不把 id 靜默變成 null；極大精確識別碼應使用 string。有效無 id 的 notification 仍執行，但任何成功/失敗都不回應；不合法 envelope 即使沒有 id 仍回 invalid-request。無法信任 envelope 的 id 採 null，之後的 method/params/domain failure 保留已驗 id。

非空 batch 序列執行，每項獨立 Worktree/runtime/config/audit/timer state。壞 member 或單筆失敗不阻斷其餘項目；nested array 是 invalid member。空 batch 回單一 invalid-request object；有效 notification 的 response 省略，全 notification 不回內容或 []。batch 不代表全域 transaction，不去重 id、不自動重試或回滾前筆 mutation。Data Service/session 仍由原 resource owner 收尾，不跨 roots 共用。

錯誤分類：-32700 parse、-32600 invalid request、-32601 未註冊/不可用 method、-32602 method params、-32603 未知內部或編碼失敗。已知 domain/runtime failure 使用 implementation server error -32000，data 保留穩定 code、安全 scope/reason/recovery_hint；不直接序列化含 stack/cause 的 ErrorObject/context。config MODULE_DISABLED 為 -32601，Handbook maintenance ModuleStatus 與 WorktreeList 為 result。不能把所有 TypeError 或任意 code 屬性都當 domain failure。

成功處理訊息的 process exit0，包括已回 RPC error 的情況；stdin/stdout/啟動失敗才 exit1 並送安全 stderr 診斷。stdout 寫失敗不遞迴重寫 error。Call failure 必須能被捕捉，不在 runtime/domain process.exit，也不逐筆註冊 process-exit listener。RPC response 不經 feedback、Markdown 或 domain budget 截斷器。本階段不新增 input bytes/batch-size/operation-timeout 數字，不承諾 hard cancellation；既有 domain 查詢界限照原契約。

## 命名原則

Method 名稱應表達有意義的行為。採用下列原則：

- 以動作表達操作；對象不夠明確時補上領域名詞，例如 `searchText`、`readLines`、`findCallers`。
- 讓方向可讀。查「誰呼叫它」與「它呼叫誰」有不同意義，應比較明確 method 與方向參數的取捨。
- 避免用 `run`、`data`、`seq` 等名稱承載呼叫者無法直接辨認的行為。
- 讓 method 表達主要操作，payload 表達目標與條件；不要只給泛用 method，再把不同責任全部藏進 `operation` 字串。
- 名稱必須符合能力。例如 `findCallPath` 必須返回有來源關係支持的路徑，不能以 callee 名稱包含另一段字串就宣稱找到終點。
- 命名與功能必要性分開討論；替舊能力換名，不能代替確認它是否仍有產品用途。

## 七類 API 與 graph 的位置

現行七個頂層 target 是 `help`、`sql`、`cache`、`rule`、`skill`、`handbook`、`codebase`。其中 Rule、Skill、Handbook、Codebase 是語意 owner；CLI、SQL 與 cache 的責任見 [[handbook/modules]]。

Graph 是目前的關係查詢能力與投影，不是第五個語意來源。現行 `contain/call/dep/data/seq` 位於 Codebase；`f53db88` 將獨立的 graph/slice 入口併回 Codebase。下方用目前 target 對照 method 名稱，不因此核准新的 target 分類；後續若調整 graph 的 API 歸屬，需連同 owner 邊界與 ADR-001/002/003 一起討論，不能只因改名新增一個獨立儲存 owner。

## 已採用 Method

表中 repo-scoped 操作另有 `root`；required/default/minimum/argv 由 canonical schema 定義，保留既有預設值。方向以不同 method 表達，不再接受 direction；需要兩向時由 caller 分別呼叫。

| 現行 target.method | 已採用名稱 | 主要 payload | 操作意義與邊界 |
| --- | --- | --- | --- |
| `help.render` | 保留 | `{full}` | 顯示公開 API、參數與說明。 |
| `sql.run` | `sql.query` | `{query, owners}` | 執行受限的唯讀 SQL 查詢。 |
| `rule.run` | `rule.read` | `{}` | 取得規則；現行返回來源座標，是否讀回全文須另外確認。 |
| `skill.query` | `skill.search` | `{query, limit}` | 搜尋符合條件的技能。 |
| `skill.load` | `skill.read` | `{name, into}` | 讀取技能及指定展開的參考內容。 |
| `skill.list` | 保留 | `{}` | 列出技能。 |
| `handbook.read` | 保留 | `{chapter, tags, ids}` | 讀取文件；目前仍是 maintenance endpoint，名稱保留不表示功能已啟用。 |
| `cache.status` | `cache.getStatus` | `{owners}` | 取得選定 owner 的快取狀態。 |
| `cache.build` | `cache.refresh` | `{owners}` | 更新缺失或過期資料；現行 build 不等於每次強制全量重建。 |
| `cache.clear` | 保留 | `{owners}` | 清除選定 owner 的快取。 |
| `codebase.relate` | 退役 | `{token, top}` | 現行詞彙關聯排名；目標是不再提供此 method 及專屬 ranking 路徑。 |
| `codebase.token` | 退役 | `{operation, args, top}` | 現行詞彙分數管理；目標是不再提供 set/get/row/del 的公開入口。 |
| `codebase.search` | `codebase.searchText` | `{query, limit, path}` | 搜尋 source text，返回命中位置。 |
| `codebase.slice` | `codebase.readLines` | `{path, start, end}` | 讀取來源檔的指定行範圍。 |
| `codebase.contain` | `codebase.getStructure` | `{symbol, depth}` | 取得物件的結構與成員。 |
| `codebase.call`，方向 in | `codebase.findCallers` | `{symbol}` | 找出呼叫該方法的對象。 |
| `codebase.call`，方向 out | `codebase.findCallees` | `{symbol}` | 找出該方法呼叫的對象。 |
| `codebase.dep`，方向 out | `codebase.getDependencies` | `{symbol}` | 取得該物件依賴的對象。 |
| `codebase.dep`，方向 in | `codebase.getDependents` | `{symbol}` | 取得依賴該物件的對象。 |
| `codebase.data` | `codebase.getDataFlow` | `{symbol}` | 取得資料的輸入、處理與輸出去向；僅現有方法內 input/calls/return 投影，非跨程序資料流分析。 |
| `codebase.seq` | `codebase.findCallPath` | `{from, to}` | 查兩個方法之間由 graph 關係支持的呼叫路徑。 |

目標為七個 target、19 個 methods：移除 relate/token 後，call/dep 各拆成兩個方法。多 method target 必須有 exact method，未知名與省略名回 method-not-found；不保留舊名 alias，不依 flags 猜 method。單方法 target 保留短式（如 `ctx sql "SELECT ..."`、`ctx rule`）與顯式呼叫。

Symbol 接受 canonical node/address、精確 class、Class.method、file path、檔案限定 `path::Class.method`／`path::function` 或唯一 module function；多個候選回 SYMBOL_AMBIGUOUS，缺失 method 不回退到 class。Caller 必須由 canonical edge endpoint 證明，不能比對 callee 尾名；未解析外部呼叫明示 partial。findCallPath 只沿已解析的 callable endpoint，以 bounded recursive SQL 查最短已知路徑（最多 16 層、1000 個展開狀態，去除循環）；找不到表示在該 evidence/界限內未找到，不宣稱整個程式不存在路徑。圖投影不建立第二份 JS graph。WorldMap 與解構 payload parser 缺口另案保留。

## Relate、token 的退役目標與配套

精確查 target、method、payload 和 graph 關係，不需要用詞彙關聯分數猜測物件身分或路徑。Graph 在大量候選結果中可能需要排序，但這不直接支持保留現有 `relate` 的詞彙排名。

現行 `codebase.relate` 混合人工 token 分數、詞彙共現與 AST role；`codebase.token` 管理分數。Owner 已確認這兩個公開 method 不再需要，後續工作應退役它們，不能以目前仍有程式碼或測試引用為由重新保留。

TokenMatrix、token_weight 與專屬 ranking/CRUD/session 同步整條能力退役。新 cache 不建立 token_weight；既有 cache 的 legacy table 保留原資料，但 SQL authorizer 無論直接或透過 view 都禁止讀取。核心 FileBlock/cache schema 保持相容，不強制全 cache 重建、不原地 DROP 舊表。既有使用者 JSON/legacy 檔案保留，不讀取、刪除、覆寫或自動搬遷。TokenBudgetTrimmer、source parser、FileOwner 與 context budget 不屬於退役範圍。

## 採用條件與責任

Owner 的 act -> verify 授權本計畫執行與驗收；[[handbook/contract]] 擁有可觀察契約，[[handbook/modules]] 擁有模組邊界，[[handbook/decisions]] 保存決策。Handbook、schema、service、CLI help 與驗收必須對齊；不得用 help 成功代替 runtime 證明。

## Related

[[handbook/contract]], [[handbook/modules]], [[handbook/decisions]], [[handbook/evidence]]
