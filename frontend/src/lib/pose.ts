/**
 * Pose named in a free-text body description ("sitting on a bench", "baitha hua", "walking").
 * Mirrors backend/app/prompts.py so the editor knows how tall the generated person really is:
 * a seated person is ~1.3 m from floor to the top of the head, not 1.75 m, and placing them with
 * the standing height would make them far too big in the scene.
 */

export interface Pose {
  id: string
  label: string
  /** typical real height in metres from the ground to the top of the head in this pose */
  height: number
}

const STANDING: Pose = { id: 'standing', label: 'Standing', height: 1.75 }

const SITTING_WORDS = /\b(sit|sits|sitting|seated|perched|baith|baitha|baithi|baithe|baithay)\b/

const POSES: [RegExp, Pose][] = [
  [
    /\bcross[- ]?legged\b|\b(sit|sits|sitting|seated|baith\w*)\b[^.]*\b(floor|ground|grass|sand|carpet|rug|mat|zameen)\b/,
    { id: 'sitting-ground', label: 'Sitting on the ground', height: 0.95 },
  ],
  [SITTING_WORDS, { id: 'sitting', label: 'Sitting', height: 1.3 }],
  [/\b(kneel|kneels|kneeling|knelt)\b|\bon (his|her|their|one|both) knees?\b/, { id: 'kneeling', label: 'Kneeling', height: 1.25 }],
  [/\b(crouch|crouches|crouching|squat|squats|squatting)\b/, { id: 'crouching', label: 'Crouching', height: 1.0 }],
  [/\b(lying|laying|reclining|lies down|lie down)\b/, { id: 'lying', label: 'Lying down', height: 0.5 }],
  [/\b(walk|walks|walking|stroll|strolling)\b/, { id: 'walking', label: 'Walking', height: 1.75 }],
  [/\b(run|runs|running|jog|jogging|sprint\w*)\b/, { id: 'running', label: 'Running', height: 1.7 }],
  [/\b(dance|dances|dancing)\b/, { id: 'dancing', label: 'Dancing', height: 1.75 }],
  [/\b(jump|jumps|jumping)\b/, { id: 'jumping', label: 'Jumping', height: 1.75 }],
]

export function detectPose(description: string): Pose {
  const text = description.toLowerCase()
  if (/\b(standing|stands|stand|khara|khari|kharay|khare)\b/.test(text) && !SITTING_WORDS.test(text)) return STANDING
  for (const [re, pose] of POSES) if (re.test(text)) return pose
  return STANDING
}
