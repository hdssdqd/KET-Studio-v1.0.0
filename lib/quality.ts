import type { Question } from './types';

export type QualityCheck = { label: string; passed: boolean; detail: string };

/** Structural completeness checks only; these do not prove factual correctness. */
export function getContentQualityChecks(question: Question): QualityCheck[] {
  const teaching = question.teaching;
  const optionChecks = (['A', 'B', 'C', 'D'] as const).map(key => ({
    label: `选项 ${key} 辨析`,
    passed: Boolean(teaching?.options?.[key]?.trim()),
    detail: teaching?.options?.[key]?.trim() ? '已生成辨析文字' : '缺少该选项的辨析内容',
  }));
  const cardKinds = ['考点卡', '易错点卡', '记忆点卡', '拓展卡'];
  const cardsComplete = Boolean(teaching && teaching.cards.length === 4 && cardKinds.every(kind => teaching.cards.some(card => card.kind === kind && card.title.trim() && card.content.trim())));
  return [
    { label: '题干完整', passed: Boolean(question.stem.trim()), detail: question.stem.trim() ? '已填写题干' : '请补充题干' },
    { label: '四个选项齐全', passed: (['A', 'B', 'C', 'D'] as const).every(key => Boolean(question.options[key].trim())), detail: '检查原始题目的 A/B/C/D 选项' },
    { label: '正确答案已确认', passed: ['A', 'B', 'C', 'D'].includes(question.answer), detail: question.answer ? `当前答案：${question.answer}，仍需对照原题核实` : '尚未确认答案；AI 不应自行猜测' },
    { label: '原始提取文本保留', passed: Boolean(question.rawText.trim()), detail: question.rawText.trim() ? '可回看原文进行核对' : '没有保存原始文本' },
    { label: '教学导入', passed: Boolean(teaching?.intro.trim()), detail: teaching?.intro.trim() ? '内容存在' : '尚未生成或内容为空' },
    { label: '核心考点讲解', passed: Boolean(teaching?.explanation.trim()), detail: teaching?.explanation.trim() ? '内容存在' : '尚未生成或内容为空' },
    ...optionChecks,
    { label: '四张知识卡完整', passed: cardsComplete, detail: cardsComplete ? '四类知识卡均已生成' : '需包含考点、易错点、记忆点、拓展四类卡片' },
    { label: '完整讲解稿与时长', passed: Boolean(teaching?.script.trim() && teaching.estimatedSeconds >= 20 && teaching.estimatedSeconds <= 900), detail: teaching?.script.trim() ? `预计 ${teaching.estimatedSeconds} 秒` : '讲解稿或预计时长缺失' },
  ];
}
