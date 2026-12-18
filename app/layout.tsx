import type { Metadata } from 'next';
import './globals.css';
export const metadata: Metadata = { title: 'KET Studio · 英语教学视频工作台', description: 'KET 教学内容与视频制作工作台' };
export default function RootLayout({ children }: Readonly<{children: React.ReactNode}>) { return <html lang="zh-CN"><body>{children}</body></html>; }
