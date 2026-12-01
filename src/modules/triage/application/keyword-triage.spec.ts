import { PRIORITY_COLOR_SEVERITY, PriorityColor } from '@/shared/common/enums/priority-color.enum';
import { keywordTriage } from '@/modules/triage/application/keyword-triage';

describe('keywordTriage', () => {
  it('xếp thứ tự mức ưu tiên RED (0) > ORANGE (1) > YELLOW (2) > BLUE (3: Nhẹ) > GREEN (4: Định kỳ)', () => {
    expect(Object.values(PriorityColor)).toEqual([
      PriorityColor.RED,
      PriorityColor.ORANGE,
      PriorityColor.YELLOW,
      PriorityColor.BLUE,
      PriorityColor.GREEN,
    ]);
    expect(PRIORITY_COLOR_SEVERITY).toEqual({
      [PriorityColor.RED]: 0,
      [PriorityColor.ORANGE]: 1,
      [PriorityColor.YELLOW]: 2,
      [PriorityColor.BLUE]: 3,
      [PriorityColor.GREEN]: 4,
    });
    expect(PRIORITY_COLOR_SEVERITY[PriorityColor.BLUE]).toBeLessThan(
      PRIORITY_COLOR_SEVERITY[PriorityColor.GREEN],
    );
  });

  it.each([
    ['Bé bị co giật và sùi bọt mép', PriorityColor.RED],
    ['Mèo thở gấp, lưỡi tím tái', PriorityColor.RED],
    ['Chó lỡ ăn phải thuốc chuột hồi sáng', PriorityColor.RED],
    ['meo duc khong di tieu duoc tu hom qua', PriorityColor.RED],
    // Báo cáo kiểm thử 01/11/2026: hai câu này từng bị gắn GREEN.
    ['Bé có vẻ mệt mỏi, mắt lờ đờ, bụng hơi chướng và thở dốc nhẹ', PriorityColor.RED],
    ['Chó nhà em bụng căng, nôn khan mãi không ra', PriorityColor.RED],
    ['Bé nôn ra máu', PriorityColor.ORANGE],
    ['Mèo lờ đờ cả ngày', PriorityColor.ORANGE],
    ['Bé dạo này mệt mỏi', PriorityColor.YELLOW],
    ['Cún đi ngoài ra máu, lừ đừ', PriorityColor.ORANGE],
    ['Bé cún nhà em bị nôn mửa và bỏ ăn 2 ngày nay, có nguy hiểm không?', PriorityColor.ORANGE],
    ['Mèo bị ngứa và rụng lông', PriorityColor.YELLOW],
    ['Bé hắt hơi sổ mũi', PriorityColor.YELLOW],
    ['Chó nhà em bị hôi miệng và có cao răng', PriorityColor.BLUE],
    ['Bé hay liếm chân nhiều hôm nay', PriorityColor.BLUE],
    ['Bé vẫn ăn uống bình thường, muốn kiểm tra định kỳ', PriorityColor.GREEN],
  ])('%s → %s', (text, color) => {
    expect(keywordTriage(text).priorityColor).toBe(color);
  });

  it('bỏ qua dấu hiệu bị phủ định', () => {
    expect(keywordTriage('Bé không co giật, chỉ hơi ngứa').priorityColor).toBe(
      PriorityColor.YELLOW,
    );
  });

  it('không nhầm từ mất dấu: "ơi", "bé gái", "về", "con non"', () => {
    const result = keywordTriage('Bác sĩ ơi, bé gái nhà em mới về, là con non 2 tháng');
    expect(result.priorityColor).toBe(PriorityColor.GREEN);
    expect(result.extractedKeywords).toEqual([]);
  });

  it('không khớp từ nào thì không trấn an là "không có dấu hiệu khẩn cấp"', () => {
    const reasoning = keywordTriage('Bé cứ là lạ sao ấy').raw.triage_result as {
      reasoning: string;
    };
    expect(reasoning.reasoning).not.toMatch(/chưa thấy dấu hiệu khẩn cấp/);
    expect(reasoning.reasoning).toMatch(/không loại trừ được bệnh/);
  });

  it('ghi rõ đây là đánh giá dự phòng trong raw để báo cáo và bác sĩ phân biệt được', () => {
    const result = keywordTriage('Bé bị tiêu chảy');
    expect(result.modelVersion).toBe('keyword-rules-v1');
    expect(result.raw).toMatchObject({
      fallback: 'keyword-rules',
      triage_result: { color_code: PriorityColor.YELLOW },
    });
    expect(result.extractedKeywords).toEqual(['tiêu chảy']);
  });
});
