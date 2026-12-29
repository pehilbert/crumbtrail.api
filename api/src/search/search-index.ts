import type { Connection } from 'mongoose';

/** An Atlas Search index and the collection it belongs to. */
export interface SearchIndex {
  collection: string;
  name: string;
  definition: Record<string, unknown>;
}

interface SearchIndexStatus {
  id: string;
  name: string;
  status: string;
  queryable: boolean;
}

/**
 * Creates a search index, or updates it to the current definition, and waits
 * until it is ready to use.
 */
export async function syncSearchIndex(
  connection: Connection,
  { collection: collectionName, name, definition }: SearchIndex,
  timeoutMs = 300_000,
): Promise<void> {
  // An index can't be created on a collection that doesn't exist yet.
  const existing = await connection.listCollections();
  if (!existing.some((collection) => collection.name === collectionName)) {
    await connection.createCollection(collectionName);
  }

  const collection = connection.collection(collectionName);
  const find = async () => {
    const [index] = await collection.listSearchIndexes(name).toArray();
    return index as unknown as SearchIndexStatus | undefined;
  };

  if (await find()) {
    await collection.updateSearchIndex(name, definition);
  } else {
    await collection.createSearchIndex({ name, definition });
  }

  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const index = await find();
    if (index?.status === 'READY' && index.queryable) return;
    if (index?.status === 'FAILED') {
      throw new Error(`The "${name}" search index failed to build`);
    }
    if (Date.now() > deadline) {
      throw new Error(
        `The "${name}" search index is not ready yet (status: ${index?.status ?? 'unknown'})`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}
