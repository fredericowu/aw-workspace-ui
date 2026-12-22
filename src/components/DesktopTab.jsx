// Settings > AW Desktop > Disk. Only reachable when the desktop loopback bridge answers (SettingsPanelNew gates the nav).
// Shows how full the workspace machine's disk is and lets the owner type a new size (bigger grows, smaller shrinks).
import DiskResizeControl from './DiskResizeControl';

export default function DesktopTab() {
  return (
    <div className="p-4 max-w-3xl" data-testid="desktop-tab">
      <h2 className="text-sm font-semibold mb-1">Disk</h2>
      <p className="text-xs opacity-70 mb-3">The disk of the machine this workspace runs on. Apps and downloads live here.</p>
      <DiskResizeControl />
    </div>
  );
}
