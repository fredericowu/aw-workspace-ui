// Settings > AW Desktop. Only reachable when the desktop loopback bridge answers (SettingsPanelNew gates the nav row).
// Holds the settings of the desktop app itself; the first one is the size of the workspace machine's disk.
import DiskResizeControl from './DiskResizeControl';

export default function DesktopTab() {
  return (
    <div className="p-4 max-w-3xl" data-testid="desktop-tab">
      <section className="mb-4">
        <h2 className="text-sm font-semibold mb-1">Workspace machine</h2>
        <p className="text-xs opacity-70 mb-2">The disk of the machine this workspace runs on.</p>
        <DiskResizeControl />
      </section>
    </div>
  );
}
