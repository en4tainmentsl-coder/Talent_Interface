import React from 'react';
import Markdown from 'react-markdown';
import termsMarkdown from '../../docs/legal/talent-terms.md?raw';
import { FileText } from 'lucide-react';
import { stripInternalNotice } from '../utils';
import Page from './Page';
import { TALENT_TERMS_VERSION } from '../consent';

export default function Agreement() {
  return (
    <Page className="space-y-8">
      <div className="flex items-center gap-4 mb-8">
        <div className="p-3 bg-emerald-100 rounded-2xl">
          <FileText className="w-8 h-8 text-emerald-600" />
        </div>
        <div>
          <h1 className="text-4xl font-bold tracking-tight">Artist Terms</h1>
          <p className="text-gray-500 font-medium">The terms that apply to Artists on En410.</p>
        </div>
      </div>

      <div className="bg-white border rounded-[2.5rem] p-10 shadow-sm">
        <div className="legal-doc">
          <Markdown>{stripInternalNotice(termsMarkdown)}</Markdown>
        </div>
      </div>

      {!TALENT_TERMS_VERSION && (
      <div className="bg-amber-50 border border-amber-100 rounded-3xl p-8 text-center">
        <p className="text-amber-900 font-medium">
          These terms are still in draft and are not yet in force. We will ask you to
          accept the final version before it takes effect, and we will tell you by
          email when that happens.
        </p>
      </div>
      )}
    </Page>
  );
}