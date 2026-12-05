import type { ApprovalMode, Space, SpaceStore } from "../../ports/spaces.js";

export class InMemorySpaceStore implements SpaceStore {
  private readonly spaces = new Map<string, Space>();
  private readonly favorites = new Map<string, Set<string>>();
  private readonly opens = new Map<string, Map<string, Date>>();
  private readonly approvalsByKey = new Map<string, Map<string, { mode: ApprovalMode; version: number }>>();

  async save(space: Space): Promise<void> {
    this.spaces.set(space.id, { ...space, tools: [...space.tools] });
  }
  async getBySlug(slug: string): Promise<Space | null> {
    const s = [...this.spaces.values()].find((x) => x.slug === slug && !x.deletedAt);
    return s ? { ...s, tools: [...s.tools] } : null;
  }
  async slugTaken(slug: string): Promise<boolean> {
    return [...this.spaces.values()].some((x) => x.slug === slug);
  }
  async list(): Promise<Space[]> {
    return [...this.spaces.values()].filter((s) => !s.deletedAt).map((s) => ({ ...s, tools: [...s.tools] }));
  }
  async markDeleted(id: string, at: Date): Promise<void> {
    const s = this.spaces.get(id);
    if (s) s.deletedAt = at;
  }
  async setFavorite(userId: string, spaceId: string, on: boolean): Promise<void> {
    const set = this.favorites.get(userId) ?? new Set<string>();
    if (on) set.add(spaceId);
    else set.delete(spaceId);
    this.favorites.set(userId, set);
  }
  async favoritesOf(userId: string): Promise<Set<string>> {
    return new Set(this.favorites.get(userId) ?? []);
  }
  async favoriteCounts(): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    for (const set of this.favorites.values()) for (const id of set) counts.set(id, (counts.get(id) ?? 0) + 1);
    return counts;
  }
  async recordOpen(userId: string, spaceId: string, at: Date): Promise<void> {
    const m = this.opens.get(userId) ?? new Map<string, Date>();
    m.set(spaceId, at);
    this.opens.set(userId, m);
  }
  async opensOf(userId: string): Promise<Map<string, Date>> {
    return new Map(this.opens.get(userId) ?? []);
  }
  async approvals(userId: string, spaceId: string): Promise<Map<string, { mode: ApprovalMode; version: number }>> {
    return new Map(this.approvalsByKey.get(`${userId}:${spaceId}`) ?? []);
  }
  async setApprovals(userId: string, spaceId: string, modes: Record<string, ApprovalMode>, version: number): Promise<void> {
    const key = `${userId}:${spaceId}`;
    const m = this.approvalsByKey.get(key) ?? new Map<string, { mode: ApprovalMode; version: number }>();
    for (const [tool, mode] of Object.entries(modes)) m.set(tool, { mode, version });
    this.approvalsByKey.set(key, m);
  }
}
