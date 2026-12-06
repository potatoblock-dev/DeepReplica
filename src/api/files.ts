export type FilePurpose = "user_data" | "text_recognition" | "rich_layout_recognition";

export type UploadedFile = {
  id: string;
  object: string;
  bytes: number;
  created_at: number;
  filename: string;
  purpose: string;
  expires_at?: number;
};

export type UploadFileOptions = {
  apiBase: string;
  apiKey: string;
  file: File;
  purpose: FilePurpose;
  signal?: AbortSignal;
};

/** Uploads a file to DeepSeek Files API and returns the stored file object. */
export async function uploadFile(options: UploadFileOptions): Promise<UploadedFile> {
  const base = options.apiBase.replace(/\/$/, "");
  const form = new FormData();
  // Docs require purpose before file for PDF/Office document uploads.
  form.append("purpose", options.purpose);
  form.append("file", options.file, options.file.name);

  const response = await fetch(`${base}/files`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${options.apiKey}`,
    },
    body: form,
    signal: options.signal,
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`文件上传失败 ${response.status}: ${errText.slice(0, 400)}`);
  }

  const data = (await response.json()) as UploadedFile;
  if (!data?.id) {
    throw new Error("文件上传响应缺少 file id");
  }
  return data;
}
