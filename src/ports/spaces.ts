/** Spaces: live HTML apps members publish and other members run as themselves. */

export type ApprovalMode = "allow" | "ask";

export interface Space {
  id: string;
  slug: string;
  title: string;
  description: string;
  ownerUserId: string;
  /** Current version; every update increments it. */
  version: number;
  /** Tools the current version may call, namespaced (e.g. "jira__search"). */
  tools: string[];
  /** Blob ref of the current version's HTML. */
  storageRef: string;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

export interface SpaceStore {
  /** Inserts the Space, or replaces its current-version fields; also records the version. */
  save(space: Space): Promise<void>;
  /** Live Space by slug (deleted ones are not returned). */
  getBySlug(slug: string): Promise<Space | null>;
  /** True if any Space, deleted or not, has this slug: slugs are never reused. */
  slugTaken(slug: string): Promise<boolean>;
  /** Every live Space. */
  list(): Promise<Space[]>;
  markDeleted(id: string, at: Date): Promise<void>;

  setFavorite(userId: string, spaceId: string, on: boolean): Promise<void>;
  favoritesOf(userId: string): Promise<Set<string>>;
  favoriteCounts(): Promise<Map<string, number>>;

  recordOpen(userId: string, spaceId: string, at: Date): Promise<void>;
  opensOf(userId: string): Promise<Map<string, Date>>;

  /** The viewer's choices, each with the Space version it was made for. */
  approvals(userId: string, spaceId: string): Promise<Map<string, { mode: ApprovalMode; version: number }>>;
  setApprovals(userId: string, spaceId: string, modes: Record<string, ApprovalMode>, version: number): Promise<void>;
}
