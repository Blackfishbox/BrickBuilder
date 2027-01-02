import { RELEASES, releasesByDay, type Release } from './releases';
import { DrawerDialog } from '@/components/ui/drawer-dialog';
import { useI18n } from '@/i18n/I18nProvider';
import './changelog.css';

/** What changed on each day with published versions, newest first. */
export default function ChangelogDialog({ releases = RELEASES, onClose }: { releases?: Release[]; onClose(): void }) {
  const { locale, t } = useI18n();
  const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'long' });
  return (
    <DrawerDialog title={t('project.changelog')} closeLabel={t('changelog.close')} onClose={onClose} testId="dialog-changelog">
      <div className="changelog">
        {releasesByDay(releases, day => dates.format(day)).map(release => (
          <section key={release.versionCode} data-testid={`changelog-${release.versionCode}`}>
            <header>
              <h3>{t('changelog.version', { version: release.version })}</h3>
              <time dateTime={release.date}>{dates.format(new Date(release.date))}</time>
            </header>
            {release[locale].length === 1
              ? <p>{release[locale][0]}</p>
              : <ul>{release[locale].map((note, index) => <li key={index}>{note}</li>)}</ul>}
          </section>
        ))}
      </div>
    </DrawerDialog>
  );
}
