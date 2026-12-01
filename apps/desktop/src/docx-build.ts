/** DOCX 打包纯构造器：主线程回退与 worker_threads 共用。 */
import { Document, HeadingLevel, Packer, Paragraph } from "docx";

export async function buildDocxBuffer(title: string, text: string): Promise<Buffer> {
  let body = text;
  if (body.startsWith(`《${title}》\n`)) body = body.slice(title.length + 3).trimStart();
  else if (body.startsWith(`${title}\n`)) body = body.slice(title.length + 1).trimStart();
  return Packer.toBuffer(
    new Document({
      sections: [
        {
          children: [
            new Paragraph({ text: title, heading: HeadingLevel.TITLE }),
            ...body
              .split("\n")
              .map((line) => new Paragraph({ text: line, spacing: { after: 160 } })),
          ],
        },
      ],
    }),
  );
}
