import { Link } from 'react-router';
import { LIMITS } from '@omni/shared';
import { DOCS_EFFECTIVE, HELP_PATHS, SUPPORT_EMAIL, mailto } from './links';
import { DocSection, PageHead, Toc, useDocumentTitle } from './ui';

const SECTIONS = [
  { id: 'account', title: 'Аккаунт' },
  { id: 'content', title: 'Публикации и переписка' },
  { id: 'moderation', title: 'Жалобы и ограничения' },
  { id: 'availability', title: 'Работа сервиса' },
];

export function TermsPage() {
  useDocumentTitle('Условия использования — Sunnet');
  return (
    <article className="help-doc">
      <PageHead eyebrow="Документы" title="Условия использования" lead="Правила для аккаунтов, переписок, каналов и публикаций Sunnet.">
        <p className="help-meta">Редакция от <time dateTime={DOCS_EFFECTIVE.iso}>{DOCS_EFFECTIVE.label}</time></p>
      </PageHead>
      <Toc items={SECTIONS} />
      <DocSection n={1} {...SECTIONS[0]!}>
        <p>Аккаунт Sunnet можно создать с {LIMITS.minAge} лет. Используйте адрес почты, к которому у вас есть доступ, и защищайте пароль, ключи доступа и коды входа. При регистрации применяются эти условия и политика конфиденциальности.</p>
        <p><Link to={HELP_PATHS.privacy}>Политика конфиденциальности</Link></p>
      </DocSection>
      <DocSection n={2} {...SECTIONS[1]!}>
        <p>Публикуйте материалы, которыми вправе делиться. Sunnet хранит и передаёт их выбранной вами аудитории, создаёт обложки, показывает публикации в ленте и доставляет уведомления. Уважайте чужую приватность и авторские права.</p>
      </DocSection>
      <DocSection n={3} {...SECTIONS[2]!}>
        <p>Запрещены мошенничество, спам, выдача себя за другого человека, попытки получить доступ к чужому аккаунту и распространение незаконных материалов. Жалобу можно подать через меню публикации или профиля. По результатам рассмотрения Sunnet может скрыть материал или ограничить доступ к аккаунту. Если вы считаете решение ошибочным, напишите в поддержку и укажите ссылку или номер жалобы.</p>
      </DocSection>
      <DocSection n={4} {...SECTIONS[3]!}>
        <p>Доступность функций зависит от браузера, сети и устройства. Функции могут меняться с обновлениями. Аккаунт можно удалить в настройках. Вопросы по этим условиям принимает служба поддержки.</p>
        <p><a href={mailto('Условия использования')}>{SUPPORT_EMAIL}</a></p>
      </DocSection>
    </article>
  );
}
