export function isAddressCovered(
  areas: ReadonlyArray<{
    mode: string;
    centerLat: number | null;
    centerLng: number | null;
    radiusKm: number | { toString(): string } | null;
  }>,
  address: { lat: number | null; lng: number | null },
): boolean {
  if (address.lat === null || address.lng === null) return false;
  const { lat, lng } = address;
  return areas.some((area) => {
    if (
      area.mode !== 'RADIUS' ||
      area.centerLat === null ||
      area.centerLng === null ||
      !area.radiusKm
    )
      return false;
    const radians = (value: number) => (value * Math.PI) / 180;
    const latDelta = radians(lat - area.centerLat);
    const lngDelta = radians(lng - area.centerLng);
    const a = Math.min(
      1,
      Math.max(
        0,
        Math.sin(latDelta / 2) ** 2 +
          Math.cos(radians(area.centerLat)) *
            Math.cos(radians(lat)) *
            Math.sin(lngDelta / 2) ** 2,
      ),
    );
    return (
      6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) <=
      Number(area.radiusKm)
    );
  });
}
