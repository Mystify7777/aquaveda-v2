# Learn discovery query contract

Issue #232 implements the public Learn discovery query defined by ADR-0011.

## Public query keys

| Key | Meaning | Serialization |
| --- | --- | --- |
| `q` | title/body search | one string |
| `category` | one active canonical Category slug | one string |
| `topic` | active Topic slugs | repeated query key |
| `region` | canonical normalized Region keys | repeated query key |
| `page` | pagination page | existing pagination contract |
| `limit` | pagination size | existing pagination contract |

Example:

`/api/v1/knowledge?q=rainwater&category=water_conservation&topic=rainwater_harvesting&topic=water_reuse&region=bihar&region=jharkhand&page=1&limit=20`

Facet semantics are:

`approved AND category AND topic-facet AND region-facet AND search`

Topic and Region values are OR within their own facet.

## Search strategy

The current AquaVeda deployment uses self-managed MongoDB 7 rather than MongoDB Atlas Search. Issue #232 therefore uses MongoDB's built-in version-3 text index on `title` and `body`.

The query uses:

```js
{ $text: { $search: q, $caseSensitive: false, $diacriticSensitive: false } }
```

This gives token-based full-text matching over both fields and avoids an unbounded case-insensitive regex scan over article bodies. Search results are ordered by MongoDB text relevance first, then `updatedAt DESC`, then `_id ASC` for deterministic pagination.

Quoted multi-word strings are supported by MongoDB's `$text` parser as exact phrases. The search contract intentionally does not promise arbitrary substring matching.

MongoDB documents that `$text` is case-insensitive by default for version-3 text indexes and supports relevance sorting through `$meta: "textScore"`. MongoDB also documents the storage/write-performance cost of text indexes. See the MongoDB documentation referenced from the implementation review.

## Indexes

Knowledge now has these discovery indexes:

1. `knowledge_title_body_text`
   - `{ title: "text", body: "text" }`
   - owns title/body search.

2. `knowledge_approved_category_region_page`
   - `{ status: 1, category: 1, regionKey: 1, updatedAt: -1, _id: 1 }`
   - supports the approved-only Category/Region facet shape and deterministic page ordering.

3. `knowledge_approved_topic_page`
   - `{ status: 1, topics: 1, updatedAt: -1, _id: 1 }`
   - supports the approved-only Topic facet shape and deterministic page ordering.

No speculative taxonomy index or Region-only index is introduced.

## Performance evidence

`npm run verify:knowledge-discovery` imports the same `buildApprovedKnowledgeFilter()` and `buildApprovedKnowledgeSort()` functions used by `listApprovedKnowledge()`, applies the service page limit, and runs MongoDB `explain("executionStats")`. Its four primary discovery scenarios are:

1. selective approved + Category + Topic + Region facets;
2. approved + broad `$text` search;
3. combined approved + `$text` + Category + Topic + Region;
4. approved-only unfiltered pagination.

A separate related-Knowledge measurement is also collected. For every scenario the benchmark records:

- full `winningPlan` tree, stage inventory, index names and blocking sort stages;
- `totalKeysExamined`;
- `totalDocsExamined`;
- `nReturned`;
- repeated latency measurements with median and p95;
- the scale boundary at which the text-index strategy should be revisited.

The benchmark is reproducible with `npm --prefix server run benchmark:knowledge-discovery` against a dedicated database whose name ends in `_knowledge_benchmark`. The benchmark URI is additionally restricted to explicitly allowed local/CI hosts, must contain no credentials, and the resolved Mongoose database name is checked again before destructive writes. It generates 10,000 deterministic Knowledge documents with a verified 70/10/10/10 approved/draft/pending/rejected status distribution, all active Categories and Topics, eight Regions, overlapping taxonomy combinations, deterministic variation in taxonomy combinations and article body length, and multiple common search terms. It performs three warm-up executions followed by thirty measured executions per scenario. The fixture is recreated on each run, so no manual database preparation is required.

The benchmark deliberately separates query-plan evidence from latency evidence. `explain("executionStats")` is run once per scenario for plan evidence; latency is measured separately by executing the real `find(...).sort(...).skip(...).limit(...).lean().exec()` query or the real related aggregation pipeline repeatedly and consuming the returned documents. The related-Knowledge benchmark uses five deterministic source articles with distinct category/topic/region signatures when available. The output reports fixture status/category/topic/region counts, multi-topic coverage, body-length min/median/max, and hard correctness invariants separately from diagnostic plan observations. It does not change the production query builders or require a new search engine.

The benchmark emits the exact production filter and sort definitions and verifies that approved-only filtering remains part of every query. Empty/small local datasets provide query-plan smoke evidence only, not representative performance evidence. No case-insensitive regex scan is introduced. CI runs the benchmark against MongoDB 7 using the same service topology as the backend suite and uploads the JSON measurement as a build artifact. Plan observations such as COLLSCAN or blocking SORT are diagnostic output rather than unconditional CI failures because a valid MongoDB plan may vary by version and data distribution; hard fixture/query invariants do fail the benchmark.

## Scale boundary

This strategy is appropriate for the current small application-owned Knowledge corpus and the self-managed MongoDB deployment. Revisit it when measured broad-search latency or text-index storage/write cost becomes material for production traffic, or when the corpus/traffic grows enough that Atlas Search becomes operationally justified.

A migration to MongoDB Search/Atlas Search would be a separate architecture decision, not an incidental optimization inside #232.

## Taxonomy metadata (#233)

`GET /api/v1/knowledge/taxonomy` is public and read-only.

It returns:

- active Category terms;
- active Topic terms;
- Region options derived only from approved Knowledge;
- one Region option per canonical normalized `regionKey`;
- deterministic Region display labels;
- canonical query-key/serialization metadata.

The endpoint is cacheable for 60 seconds. Taxonomy terms remain source-controlled; there is no runtime taxonomy mutation endpoint.


## Region label determinism (LRN-L6)

Region options are grouped by canonical `regionKey` from approved Knowledge only. If a canonical key has an explicit source-controlled alias in `REGION_ALIASES`, the alias is the preferred display label. Otherwise, NFKC + Unicode White_Space-normalized source labels are ordered by Unicode code point, then original UTF-8 bytes break exact normalized ties. Canonical keys are sorted by code-point order. Stored `region` values remain unchanged. The current alias registry is empty, so precedence is wired but no alias presently activates it.
