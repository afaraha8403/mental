import type { Repository } from './api';

/** The id of a repository in lists of notes. An own project keeps this id when the repository leaves the list. */
export const placeId = (r: Repository) => r.project?.id ?? r.id!;

/**
 * The id of a repository in its page address. The repository id is the same for every person who can see it,
 * so a copied link opens for a teammate. An own project without a repository keeps its own id.
 */
export const shareId = (r: Repository) => r.id ?? r.project!.id;

/** The page of a repository. */
export const repositoryPath = (r: Repository) => `/repositories/${shareId(r)}`;

/** Whether the person has notes here, of their own or through the team sync. */
export const isSynced = (r: Repository) => r.project !== null || r.team === 'joined';

/** The part of a repository name after its owner. */
export const shortName = (name: string) => name.slice(name.lastIndexOf('/') + 1);
