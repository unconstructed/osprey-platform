/** Web: downloads the CSV through a Blob link. Always true (the browser saves it). */
export async function saveCsv(csv: string, filename: string): Promise<boolean> {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    // Give the browser a moment to start the download before the link stops working.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
  return true;
}
