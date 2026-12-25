import { useState, type FormEvent } from 'react';
import { api } from '../api';
import { useAction } from '../hooks';
import { useRouter } from '../router';
import { Dialog, Section } from '../ui';
import { teamError } from './Teams';

/** Deletes a project and its synced notes, after the person typed its name. `after` is the page that opens then. */
export function DeleteProject({
  project,
  title,
  description,
  scope,
  after,
  personal,
}: {
  project: { id: string; name: string };
  title: string;
  description: string;
  /** Whose copy goes, as the end of a sentence: "for every member". */
  scope: string;
  after: string;
  /** True when only the person's own project may be deleted, never one of a team. */
  personal: boolean;
}) {
  const { navigate } = useRouter();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState('');
  const { busy, error, run } = useAction();

  function close() {
    setOpen(false);
    setConfirm('');
  }

  async function destroy(e: FormEvent) {
    e.preventDefault();
    if (confirm !== project.name) return;
    if (await run(() => api.deleteProject(project.id, confirm, personal), (err) => teamError(err, 'We could not delete it. Nothing was deleted. Try again.'))) navigate(after);
  }

  return (
    <>
      <Section title={title} tone="danger" description={description}>
        <button type="button" className="btn danger" onClick={() => setOpen(true)}>
          {title}
        </button>
      </Section>
      <Dialog open={open} title={title} onClose={close}>
        <form onSubmit={destroy} noValidate aria-label={`Confirm deleting ${project.name}`}>
          <p>
            This permanently deletes <strong>{project.name}</strong> and everything synced for it, {scope}. It cannot be undone. Local Mental notes on your
            computers are not touched.
          </p>
          <div className="field">
            <label htmlFor="delete-confirm">
              Type <code>{project.name}</code> to confirm
            </label>
            <input id="delete-confirm" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" spellCheck={false} />
          </div>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div className="btn-group">
            <button type="submit" className="btn danger" disabled={busy || confirm !== project.name}>
              {busy ? 'Deleting…' : title}
            </button>
            <button type="button" className="btn secondary" onClick={close}>
              Keep it
            </button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
