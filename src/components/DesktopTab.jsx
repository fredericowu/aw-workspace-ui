// Settings > AW Desktop > Disk. Only reachable when the desktop loopback bridge answers (SettingsPanelNew gates the nav).
// Shows how full the workspace machine's disk is and lets the owner type a new size (bigger grows, smaller shrinks).
import DiskResizeControl from './DiskResizeControl';

export default function DesktopTab() {
  return (
    <div className="p-6" data-testid="desktop-tab" style={{ maxWidth: 800 }}>
      <h2 style={{ fontSize: 22, fontWeight: 700, letterSpacing: '-.01em', margin: '0 0 4px', color: 'var(--color-text-primary)' }}>Disk</h2>
      <p style={{ fontSize: 13.5, margin: '0 0 20px', color: 'var(--color-text-secondary)' }}>The disk of the machine this workspace runs on. Apps and downloads live here.</p>
      <DiskResizeControl />
    </div>
  );
}
