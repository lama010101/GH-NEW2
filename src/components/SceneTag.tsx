'use client'

import { useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import styles from './SceneTag.module.css'

/**
 * Tells the player the round shows a period scene: there is no famous event to
 * identify, only the place and year to read from the picture.
 */
export function SceneTag({ eventId }: { eventId: string | undefined }) {
  const t = useTranslations('game')
  const [sceneId, setSceneId] = useState<string | null>(null)

  useEffect(() => {
    if (!eventId) return
    let cancelled = false
    fetch(`/api/events/scene?id=${eventId}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        if (!cancelled && body?.scene === true) setSceneId(eventId)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [eventId])

  if (!eventId || sceneId !== eventId) return null

  return (
    <div className={styles.tag} data-testid="scene-tag">
      <strong>{t('period_scene')}</strong>
      <span>{t('period_scene_hint')}</span>
    </div>
  )
}
