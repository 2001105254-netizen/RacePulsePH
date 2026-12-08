import { Frame } from 'lucide-react';
import type { UserProfile } from '../../types';
import FrameStudio from '../frames/FrameStudio';
import { AdminPageHeader, AdminPageShell } from './AdminPageChrome';

export default function FrameStudioPanel({ profile }: { profile: UserProfile }) {
  return (
    <AdminPageShell>
      <AdminPageHeader
        icon={<Frame className="w-5 h-5" />}
        title="Frame Studio"
        subtitle="Apply official race frames to single photos or batches, and upload transparent or dark-center frame templates."
      />
      <FrameStudio mode="staff" uid={profile.uid} />
    </AdminPageShell>
  );
}
