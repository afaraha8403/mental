import { useState } from 'react';
import type { Person, Place } from './api';
import { hostOf } from './icons';

/** How a person is named on the page. */
export const personName = (p: Pick<Person, 'name' | 'me'>): string => (p.me ? 'You' : (p.name ?? 'Someone'));

/**
 * The first of `src` that loads, or the first letter of `name`. It is decoration: the name stands beside it. A person has a
 * circle and a repository a square.
 */
function Picture({ src, name, size, square = false, own }: { src: (string | null)[]; name: string | null; size: number; square?: boolean; own?: string | null }) {
  const [broken, setBroken] = useState<string[]>([]);
  const className = square ? 'avatar square' : 'avatar';
  const shown = src.find((s) => s && !broken.includes(s));
  if (shown)
    return (
      <img
        className={shown === own ? `${className} icon-tile` : className}
        src={shown}
        alt=""
        width={size}
        height={size}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setBroken((b) => [...b, shown])}
      />
    );
  return (
    <span className={`${className} letter`} style={{ width: size, height: size, fontSize: Math.round(size * 0.45) }} aria-hidden="true">
      {(name ?? '?').replace(/^@/, '').charAt(0).toUpperCase()}
    </span>
  );
}

/** The profile picture of a person on GitHub. Its address stays the same when they change it, so the page always has the new one. */
export const Avatar = ({ src, name, size = 24 }: { src: string | null; name: string | null; size?: number }) => <Picture src={[src]} name={name} size={size} />;

/**
 * The picture of a repository: its own icon, else the picture of its owner. The mark on the corner says where the code is.
 * With `named` a screen reader reads that, too.
 */
export function RepoPicture({ repository: r, size = 24, named = false }: { repository: Pick<Place, 'name' | 'avatar' | 'icon' | 'origin'>; size?: number; named?: boolean }) {
  const host = hostOf(r.origin);
  return (
    <span className="repo-picture">
      <Picture src={[r.icon, r.avatar]} own={r.icon} name={r.name.slice(r.name.lastIndexOf('/') + 1)} size={size} square />
      {host && (
        <span className="host" title={host.name}>
          {host.mark}
          {named && <span className="sr-only">{host.name}: </span>}
        </span>
      )}
    </span>
  );
}

const STACK = 4;

/** The pictures of some people, overlapping, with their names for screen readers and on hover. */
export function AvatarStack({ people, size = 24 }: { people: Person[]; size?: number }) {
  if (people.length === 0) return null;
  const names = people.map(personName).join(', ');
  return (
    <span className="avatar-stack" title={names}>
      {people.slice(0, STACK).map((p) => (
        <Avatar key={p.id} src={p.avatar} name={p.name} size={size} />
      ))}
      {people.length > STACK && <span className="avatar-more">+{people.length - STACK}</span>}
      <span className="sr-only">{names}</span>
    </span>
  );
}
