import { useState } from 'react';
import { BadgeCheck, Flag, ShieldCheck } from 'lucide-react';
import { SYSTEM_USER_ID, type UserSummary } from '@omni/shared';
import { cn, hueFor, initials } from '../lib/format';
import { Logo } from './Brand';

interface AvatarProps {
  src: string | null | undefined;
  name: string;
  id?: string;
  size?: number;
  online?: boolean;
  /** Кольцо историй: непросмотренные, просмотренные, «для близких друзей» */
  ring?: 'unseen' | 'seen' | 'close' | null;
  className?: string;
}

export function Avatar({ src, name, id, size = 40, online, ring, className }: AvatarProps) {
  const [broken, setBroken] = useState(false);
  const hue = hueFor(id ?? name);
  return (
    <span
      className={cn('avatar', ring && 'avatar--ring', ring === 'seen' && 'avatar--seen', ring === 'close' && 'avatar--close', className)}
      style={{ width: size, height: size }}
    >
      {id === SYSTEM_USER_ID ? (
        // Служебный аккаунт Sunnet — всегда с логотипом
        <Logo size={size} />
      ) : src && !broken ? (
        <img className="avatar__img" src={src} alt="" loading="lazy" decoding="async" onError={() => setBroken(true)} draggable={false} />
      ) : (
        <span
          className="avatar__fallback"
          style={{ fontSize: Math.max(11, size * 0.38), background: `linear-gradient(135deg, hsl(${hue} 70% 60%), hsl(${(hue + 40) % 360} 70% 45%))` }}
          aria-hidden
        >
          {initials(name)}
        </span>
      )}
      {online && <span className="avatar__online" aria-label="в сети" />}
    </span>
  );
}

/** Значок администратора Sunnet: золотой щит рядом с именем. */
export function AdminMark({ size = 16 }: { size?: number }) {
  return <ShieldCheck className="admin-mark" size={size} aria-label="Администратор Sunnet" />;
}

/** Значок владельца площадки: корона — отдельно от админского щита. */
export function OwnerMark({ size = 16 }: { size?: number }) {
  return <BadgeCheck className="verified" size={size} aria-label="Владелец Sunnet" />;
}

export function Verified({ size = 16 }: { size?: number }) {
  return <BadgeCheck className="verified" size={size} aria-label="Подтверждённый аккаунт" />;
}

export function IdentityMarks({ user, size = 16 }: { user: UserSummary; size?: number }) {
  return (
    <>
      {user.owner ? <OwnerMark size={size} /> : user.verified ? <Verified size={size} /> : user.admin ? <AdminMark size={size} /> : null}
      {user.firstTester && (
        <span className="first-tester-mark" title="Первый тестер Sunnet" aria-label="Первый тестер Sunnet" role="img" style={{ width: size, height: size }}>
          <Flag size={size * 0.75} />
        </span>
      )}
    </>
  );
}
