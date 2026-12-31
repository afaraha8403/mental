import { useMemo } from 'react';
import { icons } from '../icons';
import { useRepositories } from '../repositories';
import { isSynced, shareId } from '../places';
import { Link } from '../router';
import { EmptyState, PageHeader } from '../ui';
import { NoteBrowser } from './NoteBrowser';

/** The notes of every repository in one list, with search and filters. */
export function NotesPage() {
  const { load } = useRepositories();
  const places = useMemo(
    () => (load.status === 'ready' ? load.data.repositories.filter(isSynced).map((r) => ({ id: shareId(r), name: r.name })) : []),
    [load],
  );
  return (
    <div className="page">
      <PageHeader title="Notes" />
      <NoteBrowser
        places={places}
        empty={
          <EmptyState title="No notes yet" icon={icons.notes} action={<Link to="/" className="btn">{icons.back}Go to Home</Link>}>
            Notes that you write with Mental show up here after the next sync. Home shows how to sync a repository.
          </EmptyState>
        }
      />
    </div>
  );
}
