// Read the same complete inventory for both category editors. Never assume
// the unpaginated screen catalog contains the entire server-side inventory.
export async function readCategoryInventory(entity, fields) {
  const found = new Map();
  for (let skip = 0; ; skip += 100) {
    const page = fields
      ? await entity.list('id', 100, skip, fields)
      : await entity.list('id', 100, skip);
    if (!Array.isArray(page)) throw Error('Category inventory unavailable');
    const previous = found.size;
    for (const row of page) found.set(row.id, row);
    if (page.length < 100) break;
    if (found.size === previous) throw Error('Category inventory pagination did not advance');
  }
  return [...found.values()];
}
