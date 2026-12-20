export interface DesignMdValidationResult {
  valid: boolean;
  missingSections: string[];
}

const REQUIRED_DESIGN_SECTIONS: Array<{
  id: string;
  pattern: RegExp;
}> = [
  {
    id: 'Color & Typography Tokens',
    pattern: /^#{1,3}\s+.*(?:color|palette|typography|font|token|色彩|排版)/im,
  },
  {
    id: 'Layout Skeleton',
    pattern: /^#{1,3}\s+.*(?:layout|skeleton|grid|spacing|structure|布局|骨架)/im,
  },
  {
    id: 'Component Constraints',
    pattern: /^#{1,3}\s+.*(?:component|constraint|pattern|rule|guardrail|组件|约束)/im,
  },
];

/**
 * Google Stitch Design System Pipeline.
 * Validates DESIGN.md structure and builds zero-quota-overhead export commands.
 */
export class StitchDesignPipeline {
  validateDesignMd(markdownContent: string): DesignMdValidationResult {
    const missingSections: string[] = [];
    for (const section of REQUIRED_DESIGN_SECTIONS) {
      if (!section.pattern.test(markdownContent)) {
        missingSections.push(section.id);
      }
    }
    return {
      valid: missingSections.length === 0,
      missingSections,
    };
  }

  buildExportCommand(route: 'design-md' | 'static-html', targetUrlOrPrompt: string): string[] {
    const target = targetUrlOrPrompt.trim();
    if (!target) {
      throw new Error('targetUrlOrPrompt must be a non-empty URL or prompt.');
    }
    if (route === 'design-md') {
      return ['npx', '@google/stitch', 'extract-design-md', '--target', target, '--out', 'DESIGN.md'];
    }
    return ['npx', '@google/stitch', 'export-static-html', '--prompt', target, '--out', 'stitch-preview/'];
  }
}
