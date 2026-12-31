import { Loader2 } from 'lucide-react';
import { t } from '../lib/language';

interface Props {
  progress: string;
  stopping: boolean;
  stop: () => void;
}

export function SourceUploadProgress({ progress, stopping, stop }: Props) {
  return (
    <div className="source-progress">
      <span role="status"><Loader2 size={14} className="spin" />{progress}</span>
      {!stopping && <button type="button" className="link-btn" onClick={stop}>{t('停止导入', 'Stop import')}</button>}
    </div>
  );
}
