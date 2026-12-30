import type { Repository } from './api';

/** The id of a repository in addresses and in lists of notes. */
export const placeId = (r: Repository) => r.project?.id ?? r.id!;

/** The page of a repository. An own project keeps its address when the repository leaves the list. */
export const repositoryPath = (r: Repository) => `/repositories/${placeId(r)}`;

/** Whether the person has notes here, of their own or through the team sync. */
export const isSynced = (r: Repository) => r.project !== null || r.team === 'joined';

/** The part of a repository name after its owner. */
export const shortName = (name: string) => name.slice(name.lastIndexOf('/') + 1);
