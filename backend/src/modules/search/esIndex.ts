import { type Client, errors, type estypes } from "@elastic/elasticsearch";

// The app always reads and writes through an ALIAS (env ES_INDEX, e.g. "emails") that points at one
// real, versioned index (e.g. "emails-1733050000000"). Why:
// - writes use `require_alias: true`, so if the alias is missing Elasticsearch returns an error instead
//   of silently auto-creating an "emails" index with guessed (wrong) field types;
// - the reindex script can build a fresh index and switch the alias in one atomic step (no downtime).

export const emailIndexSettings: estypes.IndicesIndexSettings = {
  number_of_shards: 1,
  number_of_replicas: 0, // single-node dev cluster: replicas would never be assigned (status would stay yellow)
  analysis: {
    analyzer: {
      // The email body is HTML: strip the tags so "<p>" or "class" are not searchable words.
      html_text: { type: "custom", tokenizer: "standard", char_filter: ["html_strip"], filter: ["lowercase"] },
    },
  },
};

export const emailIndexMappings: estypes.MappingTypeMapping = {
  dynamic: "strict", // reject documents with unexpected fields instead of guessing their type
  properties: {
    emailId: { type: "keyword" },
    batchId: { type: "keyword" },
    userId: { type: "keyword" }, // exact-match filter: users only ever see their own emails
    senderEmail: { type: "keyword" },
    // Recipient: "text" for word search ("lead1", "example.com") + "keyword" for exact match and sorting.
    to: { type: "text", fields: { keyword: { type: "keyword" } } },
    subject: { type: "text" },
    body: { type: "text", analyzer: "html_text" },
    status: { type: "keyword" },
    scheduledAt: { type: "date" },
    sentAt: { type: "date" },
    createdAt: { type: "date" },
    previewUrl: { type: "keyword", index: false }, // returned in results, never searched
  },
};

export function newPhysicalIndexName(alias: string): string {
  return `${alias}-${Date.now()}`;
}

function isAlreadyExistsError(err: unknown): boolean {
  return err instanceof errors.ResponseError && err.message.includes("resource_already_exists_exception");
}

// Creates the first index + alias if the alias does not exist yet. Idempotent and safe to call from
// several processes at once (a creation race is detected and ignored).
export async function ensureSearchIndex(es: Client, alias: string): Promise<"exists" | "created"> {
  if (await es.indices.existsAlias({ name: alias })) return "exists";
  try {
    await es.indices.create({
      index: newPhysicalIndexName(alias),
      settings: emailIndexSettings,
      mappings: emailIndexMappings,
      aliases: { [alias]: {} },
    });
    return "created";
  } catch (err) {
    // Another process created it between our check and our create.
    if (isAlreadyExistsError(err) && (await es.indices.existsAlias({ name: alias }))) return "exists";
    throw err;
  }
}

// Used by the reindex script: create a new empty index (not yet behind the alias).
export async function createPhysicalIndex(es: Client, alias: string): Promise<string> {
  const index = newPhysicalIndexName(alias);
  await es.indices.create({ index, settings: emailIndexSettings, mappings: emailIndexMappings });
  return index;
}

// Atomically point the alias at `newIndex` (removing it from any old index), then delete the old ones.
export async function swapAlias(es: Client, alias: string, newIndex: string): Promise<string[]> {
  const oldIndices = (await es.indices.existsAlias({ name: alias }))
    ? Object.keys(await es.indices.getAlias({ name: alias }))
    : [];
  await es.indices.updateAliases({
    actions: [
      ...oldIndices.map((index) => ({ remove: { index, alias } })),
      { add: { index: newIndex, alias } },
    ],
  });
  for (const index of oldIndices) await es.indices.delete({ index });
  return oldIndices;
}
