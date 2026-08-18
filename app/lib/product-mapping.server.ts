function normalizeKeyPart(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export function getPreferredProductMappingKey(input: {
  itemCode?: string | null;
  itemId?: string | null;
  listingId?: string | null;
}): string | null {
  return (
    normalizeKeyPart(input.itemCode) ??
    normalizeKeyPart(input.itemId) ??
    normalizeKeyPart(input.listingId)
  );
}

export function getProductMappingKeyCandidates(input: {
  itemCode?: string | null;
  itemId?: string | null;
  listingId?: string | null;
}): string[] {
  return Array.from(
    new Set(
      [input.itemCode, input.itemId, input.listingId]
        .map((value) => normalizeKeyPart(value))
        .filter((value): value is string => Boolean(value)),
    ),
  );
}
