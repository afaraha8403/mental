import { useMemo } from 'react';
import { emoji } from '../emoji';
import { icons } from '../icons';
import { useRepositories } from '../repositories';
import { Link } from '../router';
import { EmptyState, PageHeader } from '../ui';
import { NoteBrowser } from './NoteBrowser';
import { placeId } from './Repositories';

/** The notes of every repository in one list, with search and filters. */
export function NotesPage() {
  const { load } = useRepositories();
  const places = useMemo(
    () => (load.status === 'ready' ? load.data.repositories.filter((r) => r.project || r.team === 'joined').map((r) => ({ id: placeId(r), name: r.name })) : []),
    [load],
  );
  return (
    <div className="page">
      <PageHeader title="Notes" description="Everything you wrote, and what your teams share with you." />
      <NoteBrowser
        places={places}
        empty={
          <EmptyState title="No notes yet" icon={emoji.notes} action={<Link to="/" className="btn">{icons.back}Go to Home</Link>}>
            Notes that you write with Mental show up here after the next sync. Home shows how to sync a repository.
          </EmptyState>
        }
      />
    </div>
  );
}
