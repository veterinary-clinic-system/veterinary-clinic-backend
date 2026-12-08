import { cleanTriageReasoning, isTraumaCase } from './ai-chat-agent.service';

describe('cleanTriageReasoning', () => {
  it('bỏ câu "Phân loại ... (CODE)" và mã màu tiếng Anh', () => {
    expect(
      cleanTriageReasoning(
        'Phân loại Khẩn cấp (YELLOW) với xác suất 81%. Triệu chứng nổi bật: Ngứa da dữ dội (nhẹ).',
      ),
    ).toBe('Dấu hiệu nổi bật: Ngứa da dữ dội.');
  });

  it('bỏ nhãn cường độ trùng nghĩa và ghi chú chưa đọc ảnh', () => {
    const out = cleanTriageReasoning(
      'Bé nguy kịch (RED). Yếu sức / Suy nhược nặng (nặng). Chưa đọc được ảnh/video gửi kèm nên đánh giá chỉ dựa trên mô tả.',
    );
    expect(out).toBe('Bé nguy kịch. Yếu sức / Suy nhược nặng.');
  });

  it('chuỗi rỗng -> null', () => {
    expect(cleanTriageReasoning('  ')).toBeNull();
  });
});

describe('isTraumaCase', () => {
  it('nhận ra ca tai nạn', () => {
    expect(isTraumaCase('Bé bị xe tông, chảy máu nhiều, co giật')).toBe(true);
    expect(isTraumaCase('be nga tu lau 3 xuong')).toBe(true);
  });
  it('không nhầm ca nội khoa', () => {
    expect(isTraumaCase('Bé nôn mửa, tiêu chảy ra máu, bỏ ăn')).toBe(false);
  });
});
