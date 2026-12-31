'use client'

import { useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { supabaseBrowser } from '@/core/supabaseBrowser'
import styles from './PracticeModeTag.module.css'

type PracticeMode =
  | { kind: 'journey'; stageNumber: number }
  | { kind: 'daily' }
  | { kind: 'practice' }

/**
 * Small fixed mode label for the practice play screen. The lookup is fully
 * DB-backed; nothing renders until both ownership tables have answered, so a
 * Practice label can never flash on a Journey or Daily game.
 */
export function PracticeModeTag({ gameId }: { gameId: string }) {
  const t = useTranslations('game')
  const [mode, setMode] = useState<PracticeMode | null>(null)

  useEffect(() => {
    if (!gameId) return
    let cancelled = false
    ;(async () => {
      const journeyRes = await supabaseBrowser
        .from('journey_playthroughs')
        .select('stage_id')
        .eq('session_id', gameId)
        .limit(1)
      if (cancelled) return
      if (journeyRes.error) return

      const journeyRow = (journeyRes.data?.[0] ?? null) as { stage_id?: string } | null
      if (journeyRow?.stage_id) {
        const stageRes = await supabaseBrowser
          .from('journey_stages')
          .select('stage_number')
          .eq('id', journeyRow.stage_id)
          .maybeSingle()
        if (cancelled || stageRes.error) return
        const stageNumber = Number((stageRes.data as { stage_number?: number | string } | null)?.stage_number)
        if (Number.isFinite(stageNumber)) {
          setMode({ kind: 'journey', stageNumber })
        }
        return
      }

      const dailyRes = await supabaseBrowser
        .from('daily_attempts')
        .select('game_id')
        .eq('game_id', gameId)
        .limit(1)
      if (cancelled || dailyRes.error) return
      if ((dailyRes.data?.length ?? 0) > 0) {
        setMode({ kind: 'daily' })
      } else {
        setMode({ kind: 'practice' })
      }
    })()
    return () => { cancelled = true }
  }, [gameId])

  if (!mode) return null

  const label = mode.kind === 'journey'
    ? t('mode_tag_journey', { number: mode.stageNumber })
    : mode.kind === 'daily'
      ? t('mode_tag_daily')
      : t('mode_tag_practice')

  return (
    <div className={styles.tag} data-testid="practice-mode-tag">
      {label}
    </div>
  )
}
