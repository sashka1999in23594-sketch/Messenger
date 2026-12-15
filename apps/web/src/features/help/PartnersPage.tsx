import { Building2, Clapperboard, Mail, Newspaper } from 'lucide-react';
import { SUPPORT_EMAIL, mailto } from './links';
import { PageHead, useDocumentTitle } from './ui';

const topics = [
  { icon: Building2, title: 'Организации и сообщества', text: 'Расскажите, для какой команды, учебной группы или сообщества вам нужен Sunnet и какие функции вы хотите проверить.' },
  { icon: Clapperboard, title: 'Авторы', text: 'Предложите совместную публикацию, запуск канала или премьеру. Добавьте ссылку на свою работу и укажите предполагаемые сроки.' },
  { icon: Newspaper, title: 'Редакции', text: 'Укажите тему материала, издание, интересующие вопросы и срок ответа.' },
];

export function PartnersPage() {
  useDocumentTitle('Сотрудничество — Sunnet');
  return (
    <article className="help-doc">
      <PageHead eyebrow="Sunnet" title="Сотрудничество" lead="Предложения по интеграциям, совместным проектам и публикациям." />
      {topics.map(({ icon: Icon, title, text }) => (
        <section key={title} className="help-doc__section">
          <h2><Icon size={20} aria-hidden /> {title}</h2>
          <p>{text}</p>
        </section>
      ))}
      <p><a href={mailto('Сотрудничество')}><Mail size={16} aria-hidden /> {SUPPORT_EMAIL}</a></p>
    </article>
  );
}
