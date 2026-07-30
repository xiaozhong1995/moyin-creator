// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * Timeline video export component — T17
 * Validates timeline, shows errors, calls FFmpeg runner for final MP4 export.
 */

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { FileVideo, AlertTriangle, CheckCircle, Loader2 } from 'lucide-react';
import { useTimelineProjectStore } from '@/stores/timeline-project-store';
import { useProjectStore } from '@/stores/project-store';
import { validateTimelineForExport, exportTimelineVideo } from '@/lib/export/export-service';
import type { AssetRecord } from '@/lib/render/types';
import { toast } from 'sonner';

export function TimelineExportButton() {
  const { activeProject } = useProjectStore();
  const timeline = useTimelineProjectStore((s) => s.timeline);
  const [exporting, setExporting] = useState(false);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [showValidation, setShowValidation] = useState(false);

  const handleValidate = () => {
    if (!timeline || !activeProject) {
      toast.error('No active timeline or project');
      return;
    }

    // Build asset map (placeholder - in real impl, fetch from media/asset store)
    const assets = new Map<string, AssetRecord>();
    // TODO: Query render-job-store or media-store for actual AssetRecords
    // For now, this will always fail validation if segments reference assets

    const errors = validateTimelineForExport(timeline, assets);
    setValidationErrors(errors.map(e => e.message));
    setShowValidation(true);

    if (errors.length === 0) {
      toast.success('Timeline validation passed');
    } else {
      toast.error(`${errors.length} validation error(s) found`);
    }
  };

  const handleExport = async () => {
    if (!timeline || !activeProject) return;

    setExporting(true);
    try {
      const assets = new Map<string, AssetRecord>();
      // TODO: Populate from actual asset store

      const errors = validateTimelineForExport(timeline, assets);
      if (errors.length > 0) {
        setValidationErrors(errors.map(e => e.message));
        setShowValidation(true);
        toast.error('Validation failed - fix errors before exporting');
        return;
      }

      // TODO: Show file picker dialog for outputPath
      const outputPath = `/tmp/${activeProject.name ?? 'export'}.mp4`;

      const result = await exportTimelineVideo({
        timeline,
        assets,
        outputPath,
      });

      if (result.success) {
        toast.success(`Exported: ${result.outputPath}`);
      } else {
        toast.error(`Export failed: ${result.error}`);
      }
    } finally {
      setExporting(false);
    }
  };

  if (!timeline) {
    return (
      <Alert>
        <AlertDescription>No timeline available. Create segments first.</AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        <Button
          onClick={handleValidate}
          variant="outline"
          disabled={exporting}
        >
          <AlertTriangle className="w-4 h-4 mr-2" />
          Validate Timeline
        </Button>
        <Button
          onClick={handleExport}
          disabled={exporting || validationErrors.length > 0}
        >
          {exporting ? (
            <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Exporting...</>
          ) : (
            <><FileVideo className="w-4 h-4 mr-2" />Export Video (FFmpeg)</>
          )}
        </Button>
      </div>

      {showValidation && (
        <Alert variant={validationErrors.length === 0 ? 'default' : 'destructive'}>
          {validationErrors.length === 0 ? (
            <>
              <CheckCircle className="h-4 w-4" />
              <AlertDescription>Timeline is valid and ready for export.</AlertDescription>
            </>
          ) : (
            <>
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>
                <div className="font-semibold mb-2">Validation errors:</div>
                <ul className="list-disc list-inside space-y-1 text-sm">
                  {validationErrors.map((err, i) => (
                    <li key={i}>{err}</li>
                  ))}
                </ul>
              </AlertDescription>
            </>
          )}
        </Alert>
      )}
    </div>
  );
}
