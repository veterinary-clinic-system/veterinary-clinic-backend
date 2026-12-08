import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { randomUUID } from 'crypto';
import { addMinutes, differenceInMonths, format } from 'date-fns';
import { Branch } from '@/modules/organization/domain/entities/branch.entity';
import { Service } from '@/modules/catalog/domain/entities/service.entity';
import { Doctor } from '@/modules/identity/domain/entities/doctor.entity';
import { User } from '@/modules/identity/domain/entities/user.entity';
import { Breed } from '@/modules/pets/domain/entities/breed.entity';
import { Pet } from '@/modules/pets/domain/entities/pet.entity';
import { Species } from '@/modules/pets/domain/entities/species.entity';
import {
  AppointmentsService,
  AvailabilityService,
  CreateBookingDto,
  SlotStatus,
  earliestSelfBookableStart,
  slotsCovering,
} from '@/modules/scheduling/application';
import type { DeliveryReport } from '@/modules/notification/application';
import {
  AI_PREDICTION_PROVIDER,
  AiPetCareAnswer,
  AiPredictionProvider,
  AiTriageResult,
  KEYWORD_TRIAGE_MODEL_VERSION,
  keywordTriage,
} from '@/modules/triage/application';
import { Gender } from '@/shared/common/enums/gender.enum';
import { PRIORITY_COLOR_SEVERITY, PriorityColor } from '@/shared/common/enums/priority-color.enum';
import { Role } from '@/shared/common/enums/role.enum';
import { AuthenticatedUser } from '@/shared/common/interfaces/authenticated-user.interface';
import {
  NamedOption,
  detectGender,
  detectIntents,
  detectSpeciesPrefix,
  extractEmail,
  extractOwnerName,
  extractPetName,
  extractPhone,
  matchOption,
  nameAliases,
  negatesSymptom,
  normalizeText,
  parseChoiceIndex,
  hasInvalidDateText,
  parseDate,
  parseTime,
  stripDiacritics,
  stripNegatedSymptomClauses,
} from '@/modules/assistant/domain/chat-language';
import {
  buildClinicInfoReply,
  detectClinicInfoTopics,
  serviceNamesMentioned,
} from '@/modules/assistant/domain/clinic-info';
import {
  BookingDraftDto,
  MAX_CHAT_IMAGES,
  MAX_CHAT_VIDEOS,
  SendChatMessageDto,
} from '@/modules/assistant/presentation/dto/send-chat-message.dto';

export type BookingDraft = BookingDraftDto;

export type ChatIntent =
  | 'GREETING'
  | 'THANKS'
  | 'TRIAGE'
  | 'BOOKING'
  | 'SCHEDULE_LOOKUP'
  | 'VACCINE_INFO'
  | 'RESET'
  | 'HELP';

export interface ChatTriage {
  priorityColor: PriorityColor;
  reasoning: string | null;
  suspectedDiseases: Array<{ name: string; confidence: number }>;
  analyzedImages: number;
  analyzedVideos: number;
  /** Ghi nhận khách quan của mô hình thị giác về ảnh/video (nếu có). */
  mediaFindings?: string | null;
  /** Mô hình thị giác báo ảnh/video không thấy thú cưng hoặc không xem được. */
  mediaUnusable?: boolean;
  /** Loài nằm ngoài ma trận bệnh của AI (rùa, chim, cá...) - chỉ đánh giá mức khẩn cấp. */
  unsupportedSpecies?: string | null;
}

export interface ChatBooking {
  id: string;
  code: string;
  petName: string;
  branchName: string;
  branchAddress: string;
  serviceName: string;
  /** Bác sĩ hệ thống tự phân công - khách đặt qua chat không chọn bác sĩ. */
  doctorName: string | null;
  startAt: string;
  status: string;
}

export interface ChatSchedule {
  vaccinations: Array<{
    petName: string;
    vaccineName: string;
    nextDueDate: string;
    overdue: boolean;
  }>;
  appointments: Array<{
    id: string;
    petName: string;
    branchName: string;
    serviceName: string | null;
    startAt: string;
    status: string;
    isFollowUp: boolean;
  }>;
}

export interface AssistantChatResponse {
  sessionId: string;
  reply: string;
  intent: ChatIntent;
  draft: BookingDraft;
  missingFields: string[];
  quickReplies: string[];
  suggestBooking: boolean;
  /** Việc khách hỏi cần đăng nhập (xem lịch tiêm/tái khám của chính bé). */
  requiresLogin: boolean;
  triage?: ChatTriage;
  booking?: ChatBooking;
  notifications?: DeliveryReport | null;
  schedule?: ChatSchedule;
}

interface ChatContext {
  branches: Branch[];
  services: Service[];
  species: Species[];
  breeds: Breed[];
  /** Chỉ có khi người gọi là CHỦ NUÔI đã đăng nhập - nhân viên dùng chat như khách. */
  owner: User | null;
  pets: Pet[];
}

interface BookingOutcome {
  reply: string;
  missingFields: string[];
  quickReplies: string[];
  booking?: ChatBooking;
  notifications?: DeliveryReport | null;
}

const PRIORITY_TEXT: Record<PriorityColor, string> = {
  [PriorityColor.RED]: 'CẤP CỨU - cần can thiệp y tế ngay',
  [PriorityColor.ORANGE]: 'KHẨN CẤP - nên tới phòng khám trong 1-2 giờ',
  [PriorityColor.YELLOW]: 'NÊN KHÁM TRONG NGÀY',
  [PriorityColor.BLUE]: 'NHẸ - ít khẩn cấp, có thể đặt lịch khám',
  [PriorityColor.GREEN]: 'ĐỊNH KỲ - theo dõi và chăm sóc thông thường',
};

const PRIORITY_ADVICE: Record<PriorityColor, string> = {
  [PriorityColor.RED]:
    'Bạn hãy đưa bé tới phòng khám NGAY hoặc gọi hotline - đừng chờ lịch hẹn. Giữ bé nằm yên, ' +
    'thoáng khí; không tự cho uống thuốc của người.',
  [PriorityColor.ORANGE]:
    'Bé nên được bác sĩ khám sớm trong hôm nay. Lịch hẹn trực tuyến chỉ nhận từ ngày mai, nên nếu ' +
    'tình trạng không cải thiện, bạn hãy đưa bé tới thẳng phòng khám.',
  [PriorityColor.YELLOW]:
    'Bạn nên cho bé đi khám sớm. Trong lúc chờ: cho bé nghỉ nơi yên tĩnh, uống nước sạch từng ' +
    'chút một, theo dõi ăn uống và đi vệ sinh.',
  [PriorityColor.BLUE]:
    'Tình trạng hiện ở mức nhẹ, chưa đáng lo, nhưng bạn nên đặt lịch để bác sĩ kiểm tra. Theo dõi thêm ăn ' +
    'uống, đi vệ sinh và tinh thần của bé.',
  [PriorityColor.GREEN]:
    'Bé hiện ổn định, phù hợp kiểm tra định kỳ hoặc theo dõi tại nhà: giữ vệ sinh, cho ăn uống bình thường. Nếu có biểu hiện bất thường kéo dài ' +
    'quá 2-3 ngày hoặc nặng hơn, hãy đặt lịch khám.',
};

const FIELD_QUESTIONS: Record<string, string> = {
  petChoice: 'Bạn muốn đặt lịch cho bé nào?',
  petName: 'Bé tên là gì ạ?',
  species: 'Bé là **chó, mèo** hay loài nào khác?',
  gender: 'Bé là **đực** hay **cái**?',
  branch: 'Bạn muốn khám ở **chi nhánh** nào?',
  date: 'Bạn muốn đưa bé tới **ngày nào**?',
  time: 'Khoảng **mấy giờ** hoặc buổi nào (sáng/chiều)?',
  phone: 'Cho em xin **số điện thoại** để phòng khám liên hệ xác nhận lịch hẹn',
  ownerName: 'Cho em xin **họ tên** của bạn',
};

/** Loài có trong ma trận triệu chứng-bệnh của dịch vụ AI (tiền tố tên loài, bỏ dấu). */
const MATRIX_SPECIES_PREFIXES = ['cho', 'meo', 'tho', 'hamster'];

const SEARCH_DAYS_AHEAD = 7;
const MAX_ALTERNATIVES = 3;
const NOON = '12:00';
/** Sau khoảng nghỉ lớn hơn 15 phút từ lượt trước, tự làm mới ngữ cảnh triage cũ. */
export const TRIAGE_CONTEXT_TIMEOUT_MS = 15 * 60 * 1000;
const MAX_TRACKED_SESSIONS = 5000;

@Injectable()
export class AiChatAgentService {
  private readonly logger = new Logger(AiChatAgentService.name);
  private readonly sessionLastTurn = new Map<string, number>();

  constructor(
    @Inject(AI_PREDICTION_PROVIDER)
    private readonly aiProvider: AiPredictionProvider,
    private readonly appointmentsService: AppointmentsService,
    private readonly availabilityService: AvailabilityService,
    @InjectDataSource() private readonly dataSource: DataSource,
    @InjectRepository(Branch) private readonly branchesRepository: Repository<Branch>,
    @InjectRepository(Service) private readonly servicesRepository: Repository<Service>,
    @InjectRepository(Species) private readonly speciesRepository: Repository<Species>,
    @InjectRepository(Breed) private readonly breedsRepository: Repository<Breed>,
    @InjectRepository(User) private readonly usersRepository: Repository<User>,
    @InjectRepository(Pet) private readonly petsRepository: Repository<Pet>,
    @InjectRepository(Doctor) private readonly doctorsRepository: Repository<Doctor>,
  ) {}

  async processChat(
    dto: SendChatMessageDto,
    actor: AuthenticatedUser | null,
    now: Date = new Date(),
  ): Promise<AssistantChatResponse> {
    const incomingSessionId = dto.sessionId;
    let sessionId = incomingSessionId ?? randomUUID();
    const ctx = await this.loadContext(actor);
    const draft = this.sanitizeDraft(dto.draft ?? {}, ctx);
    const awaiting = new Set(draft.awaiting ?? []);
    draft.awaiting = undefined;
    const hadActiveBooking = !!draft.active;

    const message = dto.message.trim();
    const images = (dto.images ?? []).slice(0, MAX_CHAT_IMAGES);
    const videos = (dto.videos ?? []).slice(0, MAX_CHAT_VIDEOS);
    const hasMedia = images.length > 0 || videos.length > 0;
    const intents = detectIntents(message);

    const resetSession = () => {
      this.clearBooking(draft);
      awaiting.clear();
      if (incomingSessionId) {
        this.sessionLastTurn.delete(incomingSessionId);
      }
      sessionId = randomUUID();
    };

    const respond = (
      partial: Partial<AssistantChatResponse> & Pick<AssistantChatResponse, 'reply' | 'intent'>,
    ): AssistantChatResponse => {
      if (hasTriageContext(draft)) {
        draft.lastTurnAt = now.toISOString();
        this.recordSessionTurn(sessionId, now.getTime());
      } else {
        delete draft.lastTurnAt;
        this.sessionLastTurn.delete(sessionId);
      }
      return {
        sessionId,
        draft,
        missingFields: [],
        quickReplies: [],
        suggestBooking: false,
        requiresLogin: false,
        ...partial,
      };
    };

    if (intents.reset) {
      resetSession();
      return respond({
        intent: 'RESET',
        reply: hadActiveBooking
          ? 'Dạ em đã huỷ yêu cầu đặt lịch đang dở và mở phiên trao đổi mới. Bạn cần em hỗ trợ gì thêm cho bé không ạ?'
          : 'Dạ em đã làm mới cuộc trò chuyện để bắt đầu chủ đề mới. Bạn cần em hỗ trợ gì cho bé ạ?',
        quickReplies: ['Đặt lịch khám', 'Lịch tiêm phòng của bé'],
      });
    }

    // Khoảng nghỉ > 15 phút từ lượt trước: tự làm mới ngữ cảnh triage cũ để tránh nối dồn triệu chứng.
    const previousTurnMs = this.resolveLastTurnMs(draft, incomingSessionId);
    if (
      hasTriageContext(draft) &&
      previousTurnMs !== undefined &&
      now.getTime() - previousTurnMs > TRIAGE_CONTEXT_TIMEOUT_MS
    ) {
      resetSession();
    }

    // Khách phủ nhận triệu chứng cũ / báo bé đã ổn: làm mới ngữ cảnh triage + sessionId mới.
    let symptomMessage = message;
    let negatedPriorTriage = false;
    let effectiveSymptom = intents.symptom;
    if (hasTriageContext(draft) && negatesSymptom(message)) {
      resetSession();
      negatedPriorTriage = true;
      symptomMessage = stripNegatedSymptomClauses(message);
      effectiveSymptom = detectIntents(symptomMessage).symptom;
    }

    const choosingSlot =
      (draft.offeredSlots?.length ?? 0) > 0 &&
      (parseChoiceIndex(message) !== undefined || !!parseTime(message).time);
    const bookingTurn =
      intents.booking ||
      !!draft.active ||
      choosingSlot ||
      (intents.affirm && awaiting.has('bookingConsent'));

    // Chuyển sang chủ đề không liên quan (hỏi giá, giờ mở cửa, kiến thức chăm sóc, tiêm phòng...)
    // trong khi đang giữ ngữ cảnh triage cũ (kể cả RED): làm mới phiên để không rò rỉ sang lượt sau.
    const hasMeaningfulText = /[\p{L}\d]{2,}/u.test(message);
    if (
      hasTriageContext(draft) &&
      !bookingTurn &&
      !effectiveSymptom &&
      !hasMedia &&
      !intents.affirm &&
      hasMeaningfulText
    ) {
      resetSession();
    }

    const before = { petId: draft.petId, petName: draft.petName, speciesId: draft.speciesId };
    this.mergePetFacts(message, draft, ctx, awaiting);

    // Khách chuyển sang hỏi về một bé KHÁC (khác tên, khác hồ sơ hoặc khác loài): bỏ triệu
    // chứng, ảnh và mức ưu tiên của bé trước. Trước đây "chó tiêu chảy" rồi "rùa mềm mai" bị
    // gộp thành một ca và ra "rùa bị Parvovirus".
    let contextNote = '';
    if (this.switchedPet(before, draft, message, ctx) && hasTriageContext(draft)) {
      draft.symptoms = undefined;
      draft.priorityColor = undefined;
      draft.photoUrls = undefined;
      draft.videoUrls = undefined;
      contextNote =
        '_Em hiểu bạn đang hỏi về một bé khác nên em đánh giá riêng, không gộp triệu chứng của bé trước._';
    }

    if (images.length > 0) {
      draft.photoUrls = [...(draft.photoUrls ?? []), ...images].slice(-MAX_CHAT_IMAGES);
    }
    if (videos.length > 0) {
      draft.videoUrls = [...(draft.videoUrls ?? []), ...videos].slice(-MAX_CHAT_VIDEOS);
    }

    if (intents.scheduleLookup) {
      return respond(await this.handleScheduleLookup(ctx, now));
    }

    if (intents.vaccineInfo) {
      return respond({
        intent: 'VACCINE_INFO',
        reply: vaccineGuide(detectSpeciesPrefix(message) ?? this.speciesPrefixOf(draft, ctx)),
        quickReplies: ['Đặt lịch tiêm phòng', 'Lịch tiêm phòng của bé'],
        suggestBooking: true,
      });
    }

    if (bookingTurn) {
      this.mergeBookingFacts(message, draft, ctx, awaiting, now);
    }

    let triage: ChatTriage | undefined;
    let assessment = '';
    if (effectiveSymptom || hasMedia) {
      draft.symptoms = [draft.symptoms, symptomMessage].filter(Boolean).join('\n').slice(-2000);
      const result = await this.runTriage(draft, ctx);
      if (result) {
        // Phân loại dự phòng theo từ khoá chỉ đọc chữ - không được nói là đã xem ảnh/video.
        const sawMedia = result.modelVersion !== KEYWORD_TRIAGE_MODEL_VERSION;
        const safety = keywordSafetyNet(result, draft.symptoms);
        const media = mediaAnalysis(result);
        const unsupportedSpecies = this.unsupportedSpeciesName(draft, ctx, symptomMessage);
        // Chỉ nói "đã phân tích ảnh" khi mô hình thị giác THỰC SỰ trả về ghi nhận.
        const mediaRead = sawMedia && !!media.findings;
        // Ca chấn thương do tai nạn: ma trận bệnh nội khoa không áp dụng (từng gợi ý "suy tim",
        // "sốt sữa" cho chó bị xe tông) - không liệt kê bệnh tham khảo.
        const trauma = isTraumaCase(draft.symptoms);
        draft.priorityColor = safety.priorityColor;
        triage = {
          priorityColor: safety.priorityColor,
          reasoning:
            [triageReasoning(result), safety.note, trauma ? TRAUMA_NOTE : null]
              .filter(Boolean)
              .join(' ') || null,
          // Ma trận bệnh của AI chỉ có chó/mèo/thỏ/hamster - không gợi ý bệnh cho loài khác.
          suspectedDiseases: unsupportedSpecies || trauma ? [] : result.suspectedGroups.slice(0, 3),
          analyzedImages: mediaRead ? (draft.photoUrls?.length ?? 0) : 0,
          analyzedVideos: mediaRead ? (draft.videoUrls?.length ?? 0) : 0,
          mediaFindings: sawMedia ? media.findings : null,
          mediaUnusable: sawMedia && media.unusable,
          unsupportedSpecies,
        };
      }
      assessment = buildAssessment(triage, hasMedia);
      if (contextNote) assessment = `${contextNote}\n\n${assessment}`;
    }

    // Chi nhánh, giờ mở cửa, bảng giá, hotline, loài nhận khám: trả lời bằng dữ liệu thật của
    // phòng khám. Không chen vào lượt đặt lịch ("đặt ở chi nhánh Quận 1" không phải câu hỏi).
    const clinicTopics = bookingTurn ? null : detectClinicInfoTopics(message);
    const clinicInfo = clinicTopics ? this.clinicInfoReply(clinicTopics, ctx, message) : '';

    if (bookingTurn) {
      const outcome = await this.continueBooking(
        draft,
        ctx,
        now,
        message,
        awaiting,
        intents.affirm,
      );
      return respond({
        intent: 'BOOKING',
        reply: assessment ? `${assessment}\n\n---\n\n${outcome.reply}` : outcome.reply,
        missingFields: outcome.missingFields,
        quickReplies: outcome.quickReplies,
        suggestBooking: !outcome.booking,
        triage,
        booking: outcome.booking,
        notifications: outcome.notifications,
      });
    }

    if (triage || assessment) {
      const red = triage?.priorityColor === PriorityColor.RED;
      const routine = triage?.priorityColor === PriorityColor.GREEN;
      if (red) {
        // Lời khuyên "đưa bé tới ngay / gọi hotline" đã nằm trong phần đánh giá - ở đây chỉ
        // đưa số hotline thật của từng chi nhánh, không lặp lại câu cảnh báo.
        const hotlines = ctx.branches
          .filter((b) => b.phone)
          .map((b) => `- ${b.branchName}: **${b.phone}**`)
          .join('\n');
        return respond({
          intent: 'TRIAGE',
          reply:
            `${assessment}\n\n` +
            (clinicInfo ? `${clinicInfo}\n\n` : '') +
            (hotlines ? `📞 **Hotline cấp cứu các chi nhánh:**\n${hotlines}` : ''),
          quickReplies: ['Danh sách chi nhánh', 'Hỏi vấn đề khác'],
          suggestBooking: false,
          triage,
        });
      }
      draft.awaiting = ['bookingConsent'];
      return respond({
        intent: 'TRIAGE',
        reply:
          `${assessment}\n\n` +
          (clinicInfo ? `${clinicInfo}\n\n` : '') +
          (routine
            ? 'Nếu bạn vẫn muốn bác sĩ kiểm tra định kỳ cho yên tâm, em có thể đặt lịch khám ngay.'
            : '👉 Bạn có muốn em **đặt lịch khám** cho bé luôn không ạ?'),
        quickReplies: ['Đặt lịch khám ngay'],
        suggestBooking: !routine,
        triage,
      });
    }

    if (clinicInfo) {
      return respond({
        intent: 'HELP',
        reply: `${clinicInfo}\n\nBạn cần em **đặt lịch khám** cho bé luôn không ạ?`,
        quickReplies: ['Đặt lịch khám', 'Bảng giá dịch vụ', 'Giờ mở cửa'],
        suggestBooking: true,
      });
    }

    if (intents.greeting) {
      return respond({
        intent: 'GREETING',
        reply:
          `Xin chào${ctx.owner ? ` ${ctx.owner.fullName}` : ''}! Em là **Trợ lý AI VetCare**. Em có thể:\n` +
          '1. **Đánh giá sơ bộ sức khoẻ** của bé qua mô tả, ảnh hoặc video triệu chứng.\n' +
          '2. **Đặt lịch khám tự động** - em sẽ hỏi những gì còn thiếu.\n' +
          '3. **Tra cứu lịch tiêm phòng và lịch tái khám** của bé (khi bạn đã đăng nhập).\n\n' +
          'Lịch hẹn, lịch tiêm và lịch tái khám đều được nhắc qua **Gmail** và **thông báo trên app**.',
        quickReplies: ['Đặt lịch khám', 'Lịch tiêm phòng của bé'],
      });
    }

    if (intents.thanks) {
      return respond({
        intent: 'THANKS',
        reply: 'Dạ không có gì ạ! Chúc bé luôn khoẻ mạnh. Cần gì bạn cứ nhắn em nhé 🐾',
      });
    }

    if (negatedPriorTriage) {
      return respond({
        intent: 'RESET',
        reply:
          'Dạ em đã ghi nhận và làm mới phiên trao đổi, bỏ thông tin triệu chứng trước đó. ' +
          'Bạn cần em hỗ trợ vấn đề nào khác cho bé ạ?',
        quickReplies: ['Đặt lịch khám', 'Lịch tiêm phòng của bé'],
      });
    }

    // Tin rỗng/vô nghĩa ("   ", "?") không đáng một lượt gọi LLM.
    const answer = hasMeaningfulText ? await this.answerGeneralQuestion(message) : null;
    if (answer) {
      return respond({
        intent: 'HELP',
        reply: answer.answer,
        quickReplies: answer.suggestVisit
          ? ['Đặt lịch khám', 'Lịch tiêm phòng của bé']
          : ['Đặt lịch khám', 'Lịch tiêm phòng của bé', 'Kiểm tra lịch tái khám'],
        suggestBooking: answer.suggestVisit,
      });
    }

    return respond({
      intent: 'HELP',
      reply:
        'Dạ em chưa hiểu rõ ý bạn. Bạn có thể:\n' +
        '- **Mô tả triệu chứng** của bé (hoặc gửi ảnh/video) để em đánh giá sơ bộ;\n' +
        '- Nhắn **"Đặt lịch khám"** để em đặt lịch giúp bạn;\n' +
        '- Hỏi **lịch tiêm phòng / lịch tái khám** của bé.',
      quickReplies: ['Đặt lịch khám', 'Lịch tiêm phòng của bé', 'Kiểm tra lịch tái khám'],
    });
  }

  // ------------------------------------------------------------- ngữ cảnh

  private async loadContext(actor: AuthenticatedUser | null): Promise<ChatContext> {
    const [branches, services, species, breeds] = await Promise.all([
      this.branchesRepository.find({
        where: { active: true },
        relations: ['openingHours'],
        order: { branchName: 'ASC' },
      }),
      this.servicesRepository.find({ where: { active: true }, relations: ['item'] }),
      this.speciesRepository.find(),
      this.breedsRepository.find(),
    ]);

    let owner: User | null = null;
    let pets: Pet[] = [];
    if (actor?.role === Role.PET_OWNER) {
      owner = await this.usersRepository.findOne({ where: { id: actor.userId, active: true } });
      if (owner) {
        pets = await this.petsRepository.find({
          where: { ownerId: owner.id },
          relations: ['breed', 'breed.species'],
          order: { createdAt: 'ASC' },
        });
      }
    }

    return { branches, services, species, breeds, owner, pets };
  }

  /** Bỏ mọi id trong draft không còn hợp lệ hoặc không thuộc về người đang chat. */
  private sanitizeDraft(input: BookingDraftDto, ctx: ChatContext): BookingDraft {
    const draft: BookingDraft = { ...input };
    if (draft.branchId && !ctx.branches.some((b) => b.id === draft.branchId))
      draft.branchId = undefined;
    if (draft.serviceId && !ctx.services.some((s) => s.id === draft.serviceId))
      draft.serviceId = undefined;
    if (draft.speciesId && !ctx.species.some((s) => s.id === draft.speciesId))
      draft.speciesId = undefined;
    if (draft.breedId && !ctx.breeds.some((b) => b.id === draft.breedId)) draft.breedId = undefined;
    if (draft.petId) {
      const pet = ctx.pets.find((p) => p.id === draft.petId);
      if (pet) {
        this.applyExistingPet(draft, pet);
      } else {
        draft.petId = undefined;
      }
    }
    if (ctx.owner) {
      draft.phone = undefined;
      draft.ownerFullName = undefined;
      draft.email = undefined;
    }
    return draft;
  }

  private applyExistingPet(draft: BookingDraft, pet: Pet): void {
    draft.petId = pet.id;
    draft.petName = pet.name;
    draft.breedId = pet.breedId;
    draft.speciesId = pet.breed?.speciesId;
    draft.gender = pet.gender;
  }

  private clearBooking(draft: BookingDraft): void {
    const keep = { phone: draft.phone, ownerFullName: draft.ownerFullName, email: draft.email };
    for (const key of Object.keys(draft) as Array<keyof BookingDraft>) delete draft[key];
    Object.assign(draft, keep);
  }

  private resolveLastTurnMs(draft: BookingDraft, sessionId?: string): number | undefined {
    if (draft.lastTurnAt) {
      const parsed = Date.parse(draft.lastTurnAt);
      if (!Number.isNaN(parsed)) {
        return parsed;
      }
    }
    return sessionId ? this.sessionLastTurn.get(sessionId) : undefined;
  }

  private recordSessionTurn(sessionId: string, timestampMs: number): void {
    if (this.sessionLastTurn.has(sessionId)) {
      this.sessionLastTurn.delete(sessionId);
    } else if (this.sessionLastTurn.size >= MAX_TRACKED_SESSIONS) {
      const oldestKey = this.sessionLastTurn.keys().next().value;
      if (oldestKey !== undefined) {
        this.sessionLastTurn.delete(oldestKey);
      }
    }
    this.sessionLastTurn.set(sessionId, timestampMs);
  }

  // ------------------------------------------------------------- trích thông tin

  private mergePetFacts(
    message: string,
    draft: BookingDraft,
    ctx: ChatContext,
    awaiting: Set<string>,
  ): void {
    if (ctx.pets.length > 0) {
      const chosen = matchOption(
        message,
        ctx.pets.map((pet) => ({ id: pet.id, aliases: [pet.name] })),
      );
      if (chosen) {
        this.applyExistingPet(
          draft,
          ctx.pets.find((p) => p.id === chosen)!,
        );
        return;
      }
    }

    const extracted = extractPetName(message, awaiting.has('petName') || awaiting.has('petChoice'));
    // "chó Poodle", "mèo Ba Tư": chữ viết hoa sau tên loài có thể là GIỐNG, không phải tên bé.
    const name =
      extracted && !matchOption(extracted, this.breedOptions(ctx)) ? extracted : undefined;
    if (name && normalizeText(name) !== normalizeText(draft.petName ?? '')) {
      // Đổi sang bé KHÁC thì bỏ loài/giới tính của bé cũ; còn đặt tên lần đầu cho bé đã
      // được mô tả ("bé cún nhà em bị nôn" rồi mới nói "bé tên Mon") thì giữ nguyên.
      if (draft.petName || draft.petId) {
        draft.speciesId = undefined;
        draft.breedId = undefined;
        draft.gender = undefined;
      }
      draft.petId = undefined;
      draft.petName = name;
    }
    if (draft.petId) return;

    const breedId = matchOption(message, this.breedOptions(ctx));
    if (breedId) {
      draft.breedId = breedId;
      draft.speciesId = ctx.breeds.find((b) => b.id === breedId)?.speciesId;
    }

    const prefix = detectSpeciesPrefix(message);
    const species = prefix
      ? ctx.species.find((s) => stripDiacritics(s.speciesName).startsWith(prefix))
      : undefined;
    if (species && species.id !== draft.speciesId) {
      draft.speciesId = species.id;
      if (
        draft.breedId &&
        ctx.breeds.find((b) => b.id === draft.breedId)?.speciesId !== species.id
      ) {
        draft.breedId = undefined;
      }
    }

    const gender = detectGender(message);
    if (gender) draft.gender = gender === 'MALE' ? Gender.MALE : Gender.FEMALE;
  }

  private mergeBookingFacts(
    message: string,
    draft: BookingDraft,
    ctx: ChatContext,
    awaiting: Set<string>,
    now: Date,
  ): void {
    draft.active = true;

    const branchId = matchOption(message, this.branchOptions(ctx));
    if (branchId) {
      draft.branchId = branchId;
    } else if (
      ctx.branches.length > 0 &&
      /(?:gan nhat|nao cung duoc|dau cung duoc|chi nhanh nao cung)/.test(stripDiacritics(message))
    ) {
      draft.branchId = ctx.branches[0].id;
    }

    const serviceId = matchOption(message, this.serviceOptions(ctx));
    if (serviceId) draft.serviceId = serviceId;

    const choice = parseChoiceIndex(message);
    const offered = draft.offeredSlots ?? [];
    if (choice !== undefined && offered[choice]) {
      const slot = new Date(offered[choice]);
      draft.date = format(slot, 'yyyy-MM-dd');
      draft.time = format(slot, 'HH:mm');
      draft.offeredSlots = undefined;
    } else {
      const date = parseDate(message, now);
      const { time, period } = parseTime(message);
      if (date) draft.date = date;
      if (time) {
        draft.time = time;
        draft.period = period;
      } else if (period) {
        // "Sáng Thứ 2" sau khi đã nói "9h": giữ 9h vì vẫn thuộc buổi sáng; chỉ bỏ giờ cũ khi
        // khách đổi sang buổi khác ("à thôi, buổi chiều").
        const keepsTime = draft.time && draft.time < NOON === (period === 'morning');
        if (!keepsTime) draft.time = undefined;
        draft.period = period;
      }
      if (date || time || period) draft.offeredSlots = undefined;
    }

    if (!ctx.owner) {
      const phone = extractPhone(message);
      const email = extractEmail(message);
      const ownerName = extractOwnerName(message, awaiting.has('ownerName'));
      if (phone) draft.phone = phone;
      if (email) draft.email = email;
      if (ownerName && ownerName !== draft.petName) draft.ownerFullName = ownerName;
    }
  }

  private branchOptions(ctx: ChatContext): NamedOption[] {
    return ctx.branches.map((branch) => {
      const aliases = [branch.branchName];
      const district = stripDiacritics(branch.branchName).match(/quan\s+(\d+)/);
      if (district) {
        const n = district[1];
        aliases.push(`quận ${n}`, `quan ${n}`, `q${n}`, `q ${n}`, `q.${n}`);
      }
      const short = branch.branchName.replace(/^phòng khám( thú y)?/i, '').trim();
      if (short && short !== branch.branchName) aliases.push(short);
      return { id: branch.id, aliases };
    });
  }

  private serviceOptions(ctx: ChatContext): NamedOption[] {
    const keywords: Array<[string, string[]]> = [
      ['tiem', ['tiêm', 'tiêm phòng', 'vắc xin', 'vắc-xin', 'vacxin', 'vaccine']],
      ['sieu am', ['siêu âm']],
      ['phau thuat', ['phẫu thuật', 'mổ']],
      ['da lieu', ['da liễu', 'khám da']],
      ['tong quat', ['tổng quát', 'khám sức khoẻ', 'khám sức khỏe', 'kiểm tra sức khoẻ']],
    ];
    return ctx.services.map((service) => {
      const name = service.item?.itemName ?? '';
      const plain = stripDiacritics(name);
      const extra = keywords.filter(([key]) => plain.includes(key)).flatMap(([, words]) => words);
      return { id: service.id, aliases: [name, ...extra] };
    });
  }

  private breedOptions(ctx: ChatContext): NamedOption[] {
    return ctx.breeds
      .filter((breed) => !/giong khac|chua xac dinh/.test(stripDiacritics(breed.breedName)))
      .map((breed) => ({ id: breed.id, aliases: nameAliases(breed.breedName) }));
  }

  /** Lượt này nói về một bé khác bé đang được đánh giá (khác hồ sơ, khác tên hoặc khác loài). */
  private switchedPet(
    before: { petId?: string; petName?: string; speciesId?: string },
    draft: BookingDraft,
    message: string,
    ctx: ChatContext,
  ): boolean {
    if (before.petId && draft.petId && before.petId !== draft.petId) return true;
    if (
      before.petName &&
      draft.petName &&
      normalizeText(before.petName) !== normalizeText(draft.petName)
    ) {
      return true;
    }
    if (before.speciesId && draft.speciesId && before.speciesId !== draft.speciesId) return true;
    // Loài khách nhắc không có trong danh mục (draft.speciesId không đổi được) nhưng rõ ràng
    // khác loài của bé trước.
    const mentioned = detectSpeciesPrefix(message);
    const previous = ctx.species.find((s) => s.id === before.speciesId);
    return (
      !!mentioned && !!previous && !stripDiacritics(previous.speciesName).startsWith(mentioned)
    );
  }

  /** Tên loài khi bé thuộc loài AI không có trong ma trận bệnh; null nếu là chó/mèo/thỏ/hamster. */
  private unsupportedSpeciesName(
    draft: BookingDraft,
    ctx: ChatContext,
    message: string,
  ): string | null {
    const species = ctx.species.find((s) => s.id === draft.speciesId);
    const prefix = species
      ? stripDiacritics(species.speciesName)
      : (detectSpeciesPrefix(message) ?? '');
    if (!prefix) return null;
    if (MATRIX_SPECIES_PREFIXES.some((p) => prefix.startsWith(p))) return null;
    return species?.speciesName ?? prefix;
  }

  private clinicInfoReply(
    topics: NonNullable<ReturnType<typeof detectClinicInfoTopics>>,
    ctx: ChatContext,
    message: string,
  ): string {
    const services = ctx.services
      .filter((s) => s.item?.itemName)
      .map((s) => ({ name: s.item.itemName, price: Number(s.item.unitPrice ?? 0) }))
      .sort((a, b) => a.price - b.price);
    return buildClinicInfoReply({
      topics,
      branches: ctx.branches.map((b) => ({
        branchName: b.branchName,
        address: b.address,
        phone: b.phone,
        openingHours: (b.openingHours ?? []).map((h) => ({
          dayOfWeek: h.dayOfWeek,
          openTime: h.openTime,
          closeTime: h.closeTime,
        })),
      })),
      services,
      species: ctx.species.map((sp) => ({
        speciesName: sp.speciesName,
        breedNames: ctx.breeds.filter((b) => b.speciesId === sp.id).map((b) => b.breedName),
      })),
      mentionedServiceNames: serviceNamesMentioned(
        message,
        services.map((s) => s.name),
      ),
    });
  }

  private speciesPrefixOf(draft: BookingDraft, ctx: ChatContext): string | undefined {
    const species = ctx.species.find((s) => s.id === draft.speciesId);
    return species ? stripDiacritics(species.speciesName).split(' ')[0] : undefined;
  }

  // ------------------------------------------------------------- đánh giá AI

  private async runTriage(draft: BookingDraft, ctx: ChatContext): Promise<AiTriageResult | null> {
    const species = ctx.species.find((s) => s.id === draft.speciesId);
    const breed = ctx.breeds.find((b) => b.id === draft.breedId);
    const pet = ctx.pets.find((p) => p.id === draft.petId);
    try {
      return await this.aiProvider.triage({
        symptomText: draft.symptoms ?? '',
        symptomCodes: [],
        photoUrls: draft.photoUrls ?? [],
        videoUrls: draft.videoUrls ?? [],
        petSpecies: species?.speciesName,
        petBreed:
          breed && !/giong khac/.test(stripDiacritics(breed.breedName))
            ? breed.breedName
            : undefined,
        petGender: draft.gender,
        petWeight: pet?.weight != null ? Number(pet.weight) : undefined,
        petAgeYears: pet?.birthDate
          ? differenceInMonths(new Date(), new Date(pet.birthDate)) / 12
          : undefined,
      });
    } catch (error) {
      this.logger.warn(`AI triage thất bại: ${(error as Error).message}`);
      return null;
    }
  }

  /** Câu hỏi ngoài các ý định đã biết: nhờ LLM trả lời; lỗi thì để nhánh HELP dùng câu cố định. */
  private async answerGeneralQuestion(question: string): Promise<AiPetCareAnswer | null> {
    try {
      return await this.aiProvider.answerPetCareQuestion({ question });
    } catch (error) {
      this.logger.warn(`AI hỏi đáp chung thất bại: ${(error as Error).message}`);
      return null;
    }
  }

  // ------------------------------------------------------------- đặt lịch

  private async continueBooking(
    draft: BookingDraft,
    ctx: ChatContext,
    now: Date,
    message: string,
    awaiting: Set<string> = new Set(),
    affirm = false,
  ): Promise<BookingOutcome> {
    const notes: string[] = [];
    const plainMessage = stripDiacritics(message);
    const confirming = awaiting.has('bookingConfirm');
    const pendingStart = draft.confirmStartAt;
    draft.confirmStartAt = undefined;
    if (confirming && /\b(doi|gio khac|ngay khac|khong phai)\b/.test(plainMessage)) {
      // "Đổi giờ khác": bỏ giờ đã chốt, hỏi lại.
      draft.time = undefined;
      draft.period = undefined;
      draft.offeredSlots = undefined;
    }
    if (hasInvalidDateText(message) && !parseDate(message, now)) {
      notes.push('Ngày bạn nhập không có trên lịch, bạn kiểm tra lại giúp em nhé.');
    }

    if (ctx.owner && ctx.pets.length === 1 && !draft.petId && !draft.petName) {
      this.applyExistingPet(draft, ctx.pets[0]);
      notes.push(`Em đặt cho bé **${draft.petName}** (bé duy nhất trong hồ sơ của bạn).`);
    }
    if (!draft.branchId && ctx.branches.length === 1) draft.branchId = ctx.branches[0].id;

    // Kiểm tra ngày NGAY khi khách nói, trước khi hỏi các thông tin khác - không để khách
    // khai đủ mọi thứ rồi mới biết hôm nay không đặt trực tuyến được.
    if (draft.date && new Date(`${draft.date}T23:59:59`) < earliestSelfBookableStart(now)) {
      const urgent =
        draft.priorityColor === PriorityColor.RED || draft.priorityColor === PriorityColor.ORANGE;
      draft.date = undefined;
      draft.offeredSlots = undefined;
      notes.push(
        'Lịch hẹn trực tuyến chỉ nhận **từ ngày mai** trở đi. ' +
          (urgent
            ? 'Với tình trạng hiện tại của bé, bạn hãy **đưa bé tới phòng khám ngay hôm nay** hoặc gọi hotline nhé.'
            : 'Nếu cần khám trong hôm nay, bạn vui lòng tới trực tiếp hoặc gọi cho quầy lễ tân.'),
      );
    }

    // Ngày chi nhánh nghỉ (cuối tuần, không có giờ mở cửa): báo ngay, không đợi khách khai
    // hết SĐT/họ tên rồi mới nói "không còn bác sĩ trống".
    if (draft.date && draft.branchId && !(await this.isBranchOpen(draft.branchId, draft.date))) {
      const branchName =
        ctx.branches.find((b) => b.id === draft.branchId)?.branchName ?? 'Chi nhánh';
      notes.push(
        `**${branchName}** không làm việc vào **${formatWeekday(draft.date)}**, bạn chọn ngày khác giúp em nhé.`,
      );
      draft.date = undefined;
      draft.offeredSlots = undefined;
    }

    const missing = this.missingFields(draft, ctx);
    if (missing.length > 0) {
      const dateSuggestions = missing.includes('date')
        ? await this.dateSuggestions(draft.branchId ?? ctx.branches[0]?.id, now)
        : [];
      return this.askForMissing(draft, ctx, missing, notes, dateSuggestions);
    }

    const branch = ctx.branches.find((b) => b.id === draft.branchId)!;
    const service = this.resolveService(draft, ctx);
    if (!service) {
      return {
        reply:
          'Dạ hiện phòng khám chưa mở dịch vụ khám nào để đặt trực tuyến. Bạn vui lòng gọi lễ tân giúp em nhé.',
        missingFields: [],
        quickReplies: [],
      };
    }

    const freeStarts = await this.findBookableStarts(
      draft.petId,
      branch.id,
      service.durationMinutes,
      draft.date!,
      now,
    );
    let startAt: Date | undefined;
    if (draft.time) {
      const requested = new Date(`${draft.date}T${draft.time}:00`);
      startAt = freeStarts.find((s) => s.getTime() === requested.getTime());
      if (!startAt && draft.petId) {
        // Bé đã có lịch giao với giờ khách chọn: nói rõ thay vì chỉ "không còn bác sĩ trống".
        const conflict = await this.petConflictNote(
          draft,
          requested,
          addMinutes(requested, service.durationMinutes),
        );
        if (conflict) notes.push(conflict);
      }
    } else {
      startAt = freeStarts.find((s) =>
        draft.period === 'afternoon' ? format(s, 'HH:mm') >= NOON : format(s, 'HH:mm') < NOON,
      );
    }

    if (!startAt) {
      return this.offerAlternatives(draft, branch, service, freeStarts, now, notes);
    }

    // Bước xác nhận cuối: chỉ ghi lịch khi khách đồng ý đúng khung giờ vừa tóm tắt. Trước
    // đây trợ lý ghi thẳng vào CSDL ngay khi đủ thông tin.
    const confirmed =
      confirming &&
      pendingStart === startAt.toISOString() &&
      (affirm || /\b(xac nhan|dong y|chot|dat di|dat luon)\b/.test(plainMessage));
    if (!confirmed) {
      return this.askToConfirm(draft, ctx, branch, service, startAt, notes);
    }

    return this.book(draft, ctx, branch, service, startAt, notes);
  }

  private askToConfirm(
    draft: BookingDraft,
    ctx: ChatContext,
    branch: Branch,
    service: Service,
    startAt: Date,
    notes: string[],
  ): BookingOutcome {
    draft.date = format(startAt, 'yyyy-MM-dd');
    draft.time = format(startAt, 'HH:mm');
    draft.offeredSlots = undefined;
    draft.confirmStartAt = startAt.toISOString();
    draft.awaiting = ['bookingConfirm'];
    const species = ctx.species.find((s) => s.id === draft.speciesId);
    const petLabel = `${draft.petName ?? 'bé'}${species ? ` (${species.speciesName})` : ''}`;
    const contact = ctx.owner
      ? ''
      : `- Người liên hệ: **${draft.ownerFullName ?? ''}** - ${draft.phone ?? ''}\n`;
    return {
      reply:
        (notes.length > 0 ? `${notes.join(' ')}\n\n` : '') +
        'Dạ em tóm tắt lịch hẹn, bạn kiểm tra giúp em nhé:\n' +
        `- Bé: **${petLabel}**\n` +
        `- Thời gian: **${formatSlot(startAt)}**\n` +
        `- Chi nhánh: **${branch.branchName}** - ${branch.address}\n` +
        `- Dịch vụ: **${service.item?.itemName ?? 'Khám tổng quát'}**\n` +
        contact +
        '\nBạn bấm **Xác nhận đặt lịch** để em ghi lịch, hoặc **Đổi giờ khác** nếu muốn chọn lại.',
      missingFields: ['bookingConfirm'],
      quickReplies: ['Xác nhận đặt lịch', 'Đổi giờ khác', 'Huỷ đặt lịch'],
    };
  }

  /** Giờ trống của chi nhánh, bỏ các giờ giao với lịch còn hiệu lực của chính bé này. */
  private async findBookableStarts(
    petId: string | undefined,
    branchId: string,
    durationMinutes: number,
    date: string,
    now: Date,
  ): Promise<Date[]> {
    const starts = await this.findFreeStarts(branchId, durationMinutes, date, now);
    if (!petId || starts.length === 0) return starts;
    const dayStart = new Date(`${date}T00:00:00`);
    const busy = await this.appointmentsService.findPetConflicts(
      petId,
      dayStart,
      addMinutes(dayStart, 24 * 60),
    );
    if (busy.length === 0) return starts;
    return starts.filter((s) => {
      const end = addMinutes(s, durationMinutes);
      return !busy.some((a) => a.startAt < end && a.endAt > s);
    });
  }

  private async petConflictNote(
    draft: BookingDraft,
    startAt: Date,
    endAt: Date,
  ): Promise<string | null> {
    if (!draft.petId) return null;
    const [conflict] = await this.appointmentsService.findPetConflicts(draft.petId, startAt, endAt);
    if (!conflict) return null;
    const service = conflict.service?.item?.itemName;
    return (
      `Bé **${draft.petName ?? ''}** đã có lịch hẹn${service ? ` **${service}**` : ''} lúc ` +
      `**${formatSlot(conflict.startAt)}** nên em không đặt trùng giờ được.`
    );
  }

  private missingFields(draft: BookingDraft, ctx: ChatContext): string[] {
    const missing: string[] = [];
    if (!draft.petId) {
      if (ctx.owner && ctx.pets.length > 1 && !draft.petName) {
        missing.push('petChoice');
      } else {
        if (!draft.petName) missing.push('petName');
        if (!draft.speciesId) missing.push('species');
        if (!draft.gender) missing.push('gender');
      }
    }
    if (!draft.branchId) missing.push('branch');
    if (!draft.date) missing.push('date');
    if (!draft.time && !draft.period) missing.push('time');
    if (!ctx.owner) {
      if (!draft.phone) missing.push('phone');
      if (!draft.ownerFullName) missing.push('ownerName');
    }
    return missing;
  }

  private askForMissing(
    draft: BookingDraft,
    ctx: ChatContext,
    missing: string[],
    notes: string[],
    dateSuggestions: string[],
  ): BookingOutcome {
    draft.awaiting = missing;
    const known = this.describeKnown(draft, ctx);
    const questions = missing
      .filter((field) => !(field === 'time' && missing.includes('date')))
      .map((field) => {
        if (field === 'date')
          return 'Bạn muốn đưa bé tới **ngày nào, mấy giờ** (ví dụ: sáng mai 9h, thứ 6 lúc 14h)?';
        if (field === 'phone' && !draft.email) {
          return `${FIELD_QUESTIONS.phone} (kèm **email** nếu muốn nhận thêm qua Gmail)`;
        }
        if (field === 'branch') {
          return `${FIELD_QUESTIONS.branch} (${ctx.branches.map((b) => b.branchName).join(' / ')})`;
        }
        if (field === 'petChoice') {
          return `${FIELD_QUESTIONS.petChoice} (${ctx.pets.map((p) => p.name).join(', ')})`;
        }
        return FIELD_QUESTIONS[field];
      });

    let quickReplies: string[] = [];
    if (missing.includes('petChoice')) quickReplies = ctx.pets.map((p) => p.name);
    else if (missing.includes('branch')) quickReplies = ctx.branches.map((b) => b.branchName);
    else if (missing.includes('gender') && missing.length <= 2) quickReplies = ['Đực', 'Cái'];
    else if (missing.includes('date')) quickReplies = dateSuggestions;
    else if (missing.includes('time')) quickReplies = ['Buổi sáng', 'Buổi chiều'];

    const intro =
      known.length > 0
        ? `Dạ em đã ghi nhận: ${known.join(', ')}.`
        : 'Dạ em sẽ đặt lịch khám giúp bạn!';
    return {
      reply:
        [intro, ...notes].join(' ') +
        `\n\nĐể hoàn tất lịch hẹn, bạn cho em biết thêm:\n` +
        questions.map((q, i) => `${i + 1}. ${q}`).join('\n') +
        '\n\nBạn trả lời chung trong một tin nhắn cũng được, đủ thông tin là em đặt lịch ngay.',
      missingFields: missing,
      quickReplies,
    };
  }

  private describeKnown(draft: BookingDraft, ctx: ChatContext): string[] {
    const known: string[] = [];
    const species = ctx.species.find((s) => s.id === draft.speciesId);
    if (draft.petName) {
      const genderLabel =
        draft.gender === Gender.MALE ? ', đực' : draft.gender === Gender.FEMALE ? ', cái' : '';
      known.push(
        `bé **${draft.petName}**${species ? ` (${species.speciesName}${genderLabel})` : ''}`,
      );
    } else if (species) {
      known.push(`loài **${species.speciesName}**`);
    }
    const branch = ctx.branches.find((b) => b.id === draft.branchId);
    if (branch) known.push(`chi nhánh **${branch.branchName}**`);
    const service = ctx.services.find((s) => s.id === draft.serviceId);
    if (service?.item) known.push(`dịch vụ **${service.item.itemName}**`);
    if (draft.date) {
      const when =
        draft.time ??
        (draft.period === 'afternoon'
          ? 'buổi chiều'
          : draft.period === 'morning'
            ? 'buổi sáng'
            : '');
      known.push(`thời gian **${[when, formatDay(draft.date)].filter(Boolean).join(' ')}**`);
    }
    if (draft.phone) known.push(`SĐT **${draft.phone}**`);
    return known;
  }

  private resolveService(draft: BookingDraft, ctx: ChatContext): Service | undefined {
    return (
      ctx.services.find((s) => s.id === draft.serviceId) ??
      ctx.services.find((s) => /tong quat/.test(stripDiacritics(s.item?.itemName ?? ''))) ??
      ctx.services.find((s) => /kham/.test(stripDiacritics(s.item?.itemName ?? ''))) ??
      ctx.services[0]
    );
  }

  /**
   * Mọi giờ bắt đầu còn ÍT NHẤT một bác sĩ của chi nhánh trống đủ thời lượng dịch vụ -
   * cùng nguồn sự thật (AvailabilityService) với lịch đặt trên web, nên không bao giờ
   * đề xuất giờ ngoài ca/giờ nghỉ.
   */
  private async findFreeStarts(
    branchId: string,
    durationMinutes: number,
    date: string,
    now: Date,
  ): Promise<Date[]> {
    const doctors = await this.doctorsRepository.find({ where: { branchId, active: true } });
    const earliest = earliestSelfBookableStart(now).getTime();
    const day = new Date(`${date}T00:00:00`);
    const starts = new Map<number, Date>();

    for (const doctor of doctors) {
      const availability = await this.availabilityService.getDoctorDayAvailability(
        doctor.id,
        branchId,
        day,
      );
      for (const slot of availability.slots) {
        if (slot.status !== SlotStatus.FREE || slot.startAt.getTime() < earliest) continue;
        const covered = slotsCovering(
          availability.slots,
          slot.startAt,
          addMinutes(slot.startAt, durationMinutes),
        );
        if (covered?.every((s) => s.status === SlotStatus.FREE)) {
          starts.set(slot.startAt.getTime(), slot.startAt);
        }
      }
    }

    return [...starts.values()].sort((a, b) => a.getTime() - b.getTime());
  }

  private async isBranchOpen(branchId: string, date: string): Promise<boolean> {
    const doctor = await this.doctorsRepository.findOne({ where: { branchId, active: true } });
    if (!doctor) return false;
    const day = await this.availabilityService.getDoctorDayAvailability(
      doctor.id,
      branchId,
      new Date(`${date}T00:00:00`),
    );
    return day.isBranchOpen;
  }

  /**
   * Nút gợi ý ngày: 2 ngày mở cửa gần nhất của chi nhánh ("Sáng Thứ 2 19/10"...). Gợi ý cố
   * định "Sáng mai" từng trỏ vào thứ 7/CN - đúng ngày phòng khám nghỉ.
   */
  private async dateSuggestions(branchId: string | undefined, now: Date): Promise<string[]> {
    if (!branchId) return [];
    const open: Date[] = [];
    for (let offset = 1; offset <= 10 && open.length < 2; offset++) {
      const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
      if (await this.isBranchOpen(branchId, format(day, 'yyyy-MM-dd'))) open.push(day);
    }
    const label = (d: Date) => `${WEEKDAY_LABELS[d.getDay()]} ${format(d, 'dd/MM')}`;
    return open.flatMap((d) => [`Sáng ${label(d)}`, `Chiều ${label(d)}`]).slice(0, 3);
  }

  private async offerAlternatives(
    draft: BookingDraft,
    branch: Branch,
    service: Service,
    sameDay: Date[],
    now: Date,
    notes: string[] = [],
  ): Promise<BookingOutcome> {
    const prefix =
      notes.length > 0
        ? `${notes.join(' ')}

`
        : '';
    const target = new Date(
      `${draft.date}T${draft.time ?? (draft.period === 'afternoon' ? '14:00' : '09:00')}:00`,
    );
    const options = [...sameDay]
      .sort(
        (a, b) =>
          Math.abs(a.getTime() - target.getTime()) - Math.abs(b.getTime() - target.getTime()),
      )
      .slice(0, MAX_ALTERNATIVES)
      .sort((a, b) => a.getTime() - b.getTime());

    if (options.length === 0) {
      for (
        let offset = 1;
        offset <= SEARCH_DAYS_AHEAD && options.length < MAX_ALTERNATIVES;
        offset++
      ) {
        const next = new Date(`${draft.date}T00:00:00`);
        next.setDate(next.getDate() + offset);
        const free = await this.findBookableStarts(
          draft.petId,
          branch.id,
          service.durationMinutes,
          format(next, 'yyyy-MM-dd'),
          now,
        );
        // Ngày kế tiếp: ưu tiên giờ gần giờ khách muốn nhất (9h thì đề xuất 9h, không phải 7h).
        const wantedMinutes = target.getHours() * 60 + target.getMinutes();
        const byCloseness = [...free].sort(
          (a, b) =>
            Math.abs(a.getHours() * 60 + a.getMinutes() - wantedMinutes) -
            Math.abs(b.getHours() * 60 + b.getMinutes() - wantedMinutes),
        );
        options.push(
          ...byCloseness
            .slice(0, MAX_ALTERNATIVES - options.length)
            .sort((a, b) => a.getTime() - b.getTime()),
        );
      }
    }

    const asked = draft.time
      ? `**${draft.time} ${formatDay(draft.date!)}**`
      : `**buổi ${draft.period === 'afternoon' ? 'chiều' : 'sáng'} ${formatDay(draft.date!)}**`;

    if (options.length === 0) {
      draft.date = undefined;
      draft.time = undefined;
      draft.awaiting = ['date'];
      return {
        reply:
          prefix +
          `Dạ ${asked} và cả tuần sau đó tại **${branch.branchName}** đều đã kín lịch. ` +
          'Bạn thử chọn chi nhánh khác hoặc một ngày xa hơn giúp em nhé.',
        missingFields: ['date'],
        quickReplies: [],
      };
    }

    draft.time = undefined;
    draft.offeredSlots = options.map((o) => o.toISOString());
    draft.awaiting = ['slotChoice'];
    const labels = options.map((o) => formatSlot(o));
    return {
      reply:
        prefix +
        `Dạ ${asked} tại **${branch.branchName}** ` +
        (sameDay.length === 0
          ? 'đã kín lịch cả ngày. '
          : 'không còn bác sĩ trống (đã kín lịch hoặc ngoài giờ làm việc). ') +
        `Các giờ trống gần nhất:\n` +
        labels.map((label, i) => `${i + 1}. ${label}`).join('\n') +
        '\n\nBạn chọn giờ nào (gõ số thứ tự hoặc giờ khác) em đặt ngay ạ.',
      missingFields: ['slotChoice'],
      quickReplies: labels,
    };
  }

  private async book(
    draft: BookingDraft,
    ctx: ChatContext,
    branch: Branch,
    service: Service,
    startAt: Date,
    notes: string[],
  ): Promise<BookingOutcome> {
    const phone = ctx.owner?.phone ?? draft.phone!;
    const petId = draft.petId ?? (await this.findExistingGuestPet(phone, draft.petName));
    // SĐT đã có hồ sơ thì lịch gắn vào hồ sơ đó và GIỮ tên cũ (khách chưa đăng nhập không
    // được đổi tên tài khoản của người khác) - lấy trước để báo rõ cho khách.
    const existingOwner = ctx.owner
      ? null
      : await this.usersRepository.findOne({
          where: { phone },
          select: { id: true, fullName: true },
        });

    const dto: CreateBookingDto = {
      phone,
      ownerFullName: ctx.owner?.fullName ?? draft.ownerFullName,
      email: ctx.owner ? (ctx.owner.email ?? undefined) : draft.email,
      branchId: branch.id,
      serviceId: service.id,
      startAt: startAt.toISOString(),
      ...(petId
        ? { petId }
        : {
            newPet: {
              name: draft.petName!,
              speciesId: draft.speciesId,
              breedId: draft.breedId ?? this.genericBreedId(ctx, draft.speciesId!),
              gender: draft.gender ?? Gender.ASEXUAL,
            },
          }),
      commonSymptoms: [],
      otherSymptoms: draft.symptoms || undefined,
      photoUrls: draft.photoUrls ?? [],
      videoUrls: draft.videoUrls ?? [],
    };

    try {
      const { appointment, notifications } = await this.appointmentsService.createBookingWithReport(
        dto,
        null,
      );
      const booking: ChatBooking = {
        id: appointment.id,
        code: appointment.id.slice(0, 8).toUpperCase(),
        petName: appointment.pet?.name ?? draft.petName ?? 'Thú cưng',
        branchName: branch.branchName,
        branchAddress: branch.address,
        serviceName: service.item?.itemName ?? 'Khám tổng quát',
        doctorName:
          (await this.doctorsRepository.findOne({ where: { id: appointment.doctorId } }))
            ?.fullName ?? null,
        startAt: appointment.startAt.toISOString(),
        status: appointment.status,
      };
      // Khách vãng lai không được đổi email của một hồ sơ SĐT đã có (resolveOwner giữ nguyên
      // liên hệ cũ) - nói rõ thay vì để khách tưởng tin đã tới Gmail.
      const emailIgnored =
        !ctx.owner &&
        !!draft.email &&
        !!notifications &&
        !notifications.deliveries.some((d) => d.channel === 'EMAIL');
      const ownerNameKept =
        existingOwner &&
        draft.ownerFullName &&
        normalizeText(existingOwner.fullName) !== normalizeText(draft.ownerFullName)
          ? existingOwner.fullName
          : null;
      this.clearBooking(draft);

      return {
        reply:
          (notes.length > 0 ? `${notes.join(' ')}\n\n` : '') +
          `🎉 **Đặt lịch thành công!**\n` +
          `- Bé: **${booking.petName}**\n` +
          `- Thời gian: **${formatSlot(appointment.startAt)}**\n` +
          `- Chi nhánh: **${branch.branchName}** - ${branch.address}\n` +
          `- Dịch vụ: **${booking.serviceName}**\n` +
          (booking.doctorName ? `- Bác sĩ khám: **${booking.doctorName}**\n` : '') +
          `- Mã lịch hẹn: **#${booking.code}**\n\n` +
          describeDeliveries(notifications) +
          (emailIgnored
            ? '_Số điện thoại này đã có hồ sơ tại phòng khám nên tin được gửi theo liên hệ trong ' +
              'hồ sơ; muốn nhận thêm qua Gmail, bạn đăng nhập để cập nhật email hoặc báo lễ tân._\n'
            : '') +
          (ownerNameKept
            ? `_Số điện thoại này đã có hồ sơ tại phòng khám mang tên **${ownerNameKept}** nên ` +
              'lịch hẹn được ghi theo hồ sơ đó. Muốn đổi tên, bạn đăng nhập để sửa hồ sơ hoặc ' +
              'báo lễ tân._\n'
            : '') +
          '\nPhòng khám sẽ nhắc lại trước giờ hẹn. Bạn nhớ đưa bé tới đúng giờ nhé!',
        missingFields: [],
        quickReplies: [],
        booking,
        notifications,
      };
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() < 500) {
        draft.time = undefined;
        draft.offeredSlots = undefined;
        draft.awaiting = ['time'];
        const detail = error.message;
        return {
          reply: `Dạ em chưa đặt được lịch: ${detail}. Bạn chọn giúp em một giờ khác nhé.`,
          missingFields: ['time'],
          quickReplies: ['Buổi sáng', 'Buổi chiều'],
        };
      }
      this.logger.error(
        `Đặt lịch qua trợ lý thất bại: ${(error as Error).message}`,
        (error as Error).stack,
      );
      return {
        reply:
          'Dạ hệ thống đặt lịch đang gặp sự cố, em chưa đặt được. Bạn thử lại sau ít phút hoặc gọi lễ tân giúp em nhé.',
        missingFields: [],
        quickReplies: [],
      };
    }
  }

  /**
   * Khách vãng lai đặt lại cho bé ĐÃ có hồ sơ (cùng SĐT, cùng tên bé): dùng lại hồ sơ đó
   * thay vì sinh thêm một bé trùng tên mỗi lần đặt. Không trả gì về cho khách ngoài tên
   * bé chính họ vừa gõ, nên không lộ dữ liệu của chủ số điện thoại.
   */
  private async findExistingGuestPet(phone: string, petName?: string): Promise<string | undefined> {
    if (!petName) return undefined;
    const owner = await this.usersRepository.findOne({ where: { phone } });
    if (!owner) return undefined;
    const pets = await this.petsRepository.find({ where: { ownerId: owner.id } });
    const wanted = stripDiacritics(petName);
    return pets.find((p) => stripDiacritics(p.name) === wanted)?.id;
  }

  private genericBreedId(ctx: ChatContext, speciesId: string): string {
    const ofSpecies = ctx.breeds.filter((b) => b.speciesId === speciesId);
    return (
      ofSpecies.find((b) => /giong khac|chua xac dinh/.test(stripDiacritics(b.breedName))) ??
      ofSpecies.find((b) => /\bta\b|\bco\b/.test(stripDiacritics(b.breedName))) ??
      ofSpecies[0]
    ).id;
  }

  // ------------------------------------------------------------- tra cứu lịch

  private async handleScheduleLookup(
    ctx: ChatContext,
    now: Date,
  ): Promise<
    Pick<AssistantChatResponse, 'reply' | 'intent' | 'requiresLogin' | 'schedule' | 'quickReplies'>
  > {
    if (!ctx.owner) {
      return {
        intent: 'SCHEDULE_LOOKUP',
        requiresLogin: true,
        quickReplies: [],
        reply:
          'Dạ để bảo vệ thông tin của bé, em chỉ tra cứu được **lịch tiêm phòng** và **lịch tái khám** ' +
          'khi bạn đã **đăng nhập** tài khoản chủ nuôi. Bạn đăng nhập rồi hỏi lại em nhé!\n\n' +
          'Dù chưa đăng nhập, phòng khám vẫn tự nhắc lịch tiêm và lịch tái khám qua **Gmail** (nếu hồ sơ có email).',
      };
    }

    const today = format(now, 'yyyy-MM-dd');
    const vaccinations: ChatSchedule['vaccinations'] = (
      await this.dataSource.query(
        `
        SELECT * FROM (
          SELECT DISTINCT ON (v."pet_id", v."vaccine_id")
                 pet."name"                               AS "petName",
                 item."item_name"                         AS "vaccineName",
                 to_char(v."next_due_date", 'YYYY-MM-DD') AS "nextDueDate"
            FROM "vaccinations" v
            JOIN "pets" pet ON pet."id" = v."pet_id" AND pet."deleted_at" IS NULL
            JOIN "vaccines" vaccine ON vaccine."id" = v."vaccine_id"
            JOIN "items" item ON item."id" = vaccine."item_id"
           WHERE pet."owner_id" = $1
             AND v."deleted_at" IS NULL
           ORDER BY v."pet_id", v."vaccine_id", v."vaccinated_at" DESC, v."created_at" DESC
        ) latest
        WHERE "nextDueDate" IS NOT NULL AND "nextDueDate" >= to_char($2::date - 60, 'YYYY-MM-DD')
        ORDER BY "nextDueDate" ASC
        LIMIT 10
        `,
        [ctx.owner.id, today],
      )
    ).map((row: { petName: string; vaccineName: string; nextDueDate: string }) => ({
      ...row,
      overdue: row.nextDueDate < today,
    }));

    const appointments: ChatSchedule['appointments'] = (
      await this.dataSource.query(
        `
        SELECT a."id", pet."name" AS "petName", b."branch_name" AS "branchName",
               item."item_name" AS "serviceName", a."start_at" AS "startAt", a."status",
               (a."parent_appointment_id" IS NOT NULL) AS "isFollowUp"
          FROM "appointments" a
          JOIN "pets" pet ON pet."id" = a."pet_id" AND pet."deleted_at" IS NULL
          JOIN "branches" b ON b."id" = a."branch_id"
          LEFT JOIN "services" s ON s."id" = a."service_id"
          LEFT JOIN "items" item ON item."id" = s."item_id"
         WHERE pet."owner_id" = $1
           AND a."start_at" >= $2
           AND a."status" IN ('PENDING', 'CONFIRMED')
         ORDER BY a."start_at" ASC
         LIMIT 10
        `,
        [ctx.owner.id, now],
      )
    ).map((row: Omit<ChatSchedule['appointments'][number], 'startAt'> & { startAt: Date }) => ({
      ...row,
      startAt: new Date(row.startAt).toISOString(),
    }));

    const lines: string[] = [`Dạ đây là lịch của các bé nhà **${ctx.owner.fullName}**:`, ''];
    lines.push('💉 **Lịch tiêm phòng:**');
    if (vaccinations.length === 0) {
      lines.push('- Chưa có mũi tiêm nào đến hạn trong hồ sơ.');
    } else {
      for (const v of vaccinations) {
        lines.push(
          `- Bé **${v.petName}**: ${v.vaccineName} - ${v.overdue ? '**ĐÃ QUÁ HẠN** từ' : 'đến hạn'} ${formatDay(v.nextDueDate)}`,
        );
      }
    }
    lines.push('', '🩺 **Lịch hẹn & tái khám sắp tới:**');
    if (appointments.length === 0) {
      lines.push('- Chưa có lịch hẹn nào sắp tới.');
    } else {
      for (const a of appointments) {
        lines.push(
          `- ${a.isFollowUp ? '**[Tái khám]** ' : ''}Bé **${a.petName}**: ${formatSlot(new Date(a.startAt))} ` +
            `tại ${a.branchName}${a.serviceName ? ` (${a.serviceName})` : ''}`,
        );
      }
    }
    lines.push(
      '',
      'Phòng khám sẽ nhắc trước qua **Gmail** (nếu hồ sơ có email) và **thông báo trên app**.',
    );

    const due = vaccinations.some(
      (v) => v.overdue || v.nextDueDate <= format(addMinutes(now, 60 * 24 * 14), 'yyyy-MM-dd'),
    );
    return {
      intent: 'SCHEDULE_LOOKUP',
      requiresLogin: false,
      reply: lines.join('\n'),
      schedule: { vaccinations, appointments },
      quickReplies: due ? ['Đặt lịch tiêm phòng'] : [],
    };
  }
}

// ------------------------------------------------------------------ định dạng

function formatDay(isoDate: string): string {
  const [y, m, d] = isoDate.split('-');
  return `${d}/${m}/${y}`;
}

function formatWeekday(isoDate: string): string {
  return `${WEEKDAY_LABELS[new Date(`${isoDate}T00:00:00`).getDay()]} ${formatDay(isoDate)}`;
}

const WEEKDAY_LABELS = ['Chủ nhật', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7'];

function formatSlot(date: Date): string {
  return `${format(date, 'HH:mm')} ${WEEKDAY_LABELS[date.getDay()]} ${format(date, 'dd/MM/yyyy')}`;
}

function triageReasoning(result: AiTriageResult): string | null {
  const triage = (result.raw as { triage_result?: { reasoning?: unknown } } | undefined)
    ?.triage_result;
  return typeof triage?.reasoning === 'string' ? cleanTriageReasoning(triage.reasoning) : null;
}

const TRAUMA_NOTE =
  'Đây là ca chấn thương do tai nạn nên cần bác sĩ khám và cầm máu trực tiếp; AI không gợi ý bệnh nội khoa cho trường hợp này.';

/** Tai nạn / chấn thương cơ học (xe tông, ngã cao, bị cắn...) - không phải bệnh nội khoa. */
export function isTraumaCase(text: string | undefined | null): boolean {
  if (!text) return false;
  const plain = stripDiacritics(text);
  return /\b(xe (tong|dam|can|keo|chet)|bi (xe|tong|dam|can|danh|dap|keo cua|ket)|tai nan|nga (tu|lau|cau thang|tren cao|xuong)|roi (tu|lau|xuong)|te (tu|lau|xuong)|bi (cho|meo) can|gay (chan|xuong)|vet thuong ho|chan thuong)\b/.test(
    plain,
  );
}

/**
 * Làm sạch nhận định của AI trước khi gửi khách:
 * - bỏ câu mở đầu "Phân loại <mức> (RED) với xác suất 94%." - mức ưu tiên đã có ở dòng riêng
 *   (và lưới an toàn có thể đã đổi màu, khiến nhãn trong câu này mâu thuẫn với badge);
 * - bỏ mã màu tiếng Anh còn sót "(RED)", "(YELLOW)"...;
 * - bỏ ghi chú "chưa đọc được ảnh" của AI (đã có câu báo riêng, tránh 2 câu mâu thuẫn);
 * - bỏ nhãn cường độ nội bộ "(nhẹ)/(vừa)/(nặng)" sau tên triệu chứng: dễ trùng ("Suy nhược
 *   nặng (nặng)") hoặc mâu thuẫn ("Ngứa da dữ dội (nhẹ)") với chính tên triệu chứng.
 */
export function cleanTriageReasoning(raw: string): string | null {
  let text = raw.replace(/\s+/g, ' ').trim();
  text = text.replace(/^Phân loại\s[^.]*?(\((RED|ORANGE|YELLOW|BLUE|GREEN)\))?[^.]*\.\s*/u, '');
  text = text.replace(/\s*\((RED|ORANGE|YELLOW|BLUE|GREEN)\)/g, '');
  text = text.replace(
    /\s*Chưa đọc được ảnh\/video gửi kèm nên đánh giá chỉ dựa trên mô tả\.?/u,
    '',
  );
  text = text.replace(/\s*\((nhẹ|vừa|nặng)\)/gu, '');
  text = text.replace(/Triệu chứng nổi bật:/u, 'Dấu hiệu nổi bật:').trim();
  return text || null;
}

function hasTriageContext(draft: BookingDraft): boolean {
  return !!(
    draft.symptoms ||
    draft.priorityColor ||
    draft.photoUrls?.length ||
    draft.videoUrls?.length
  );
}

/**
 * Lưới an toàn: mô hình đôi khi bỏ sót dấu hiệu khách đã viết rõ ("đi khập khiễng chân sau"
 * ra BLUE - "không ghi nhận triệu chứng nào"). Nếu luật từ khoá thấy mức NẶNG hơn thì dùng mức
 * đó và nói ra dấu hiệu bị bỏ sót. Không bao giờ hạ mức của mô hình.
 */
function keywordSafetyNet(
  result: AiTriageResult,
  symptomText: string | undefined,
): { priorityColor: PriorityColor; note: string | null } {
  if (result.modelVersion === KEYWORD_TRIAGE_MODEL_VERSION || !symptomText) {
    return { priorityColor: result.priorityColor, note: null };
  }
  // Chỉ can thiệp khi mô hình cho là KHÔNG khẩn cấp (xanh lá/xanh dương) mà mô tả lại có dấu
  // hiệu rõ - chênh lệch Vàng/Cam giữa hai bên thì tin mô hình.
  const lenient =
    result.priorityColor === PriorityColor.GREEN || result.priorityColor === PriorityColor.BLUE;
  if (!lenient) return { priorityColor: result.priorityColor, note: null };
  const rules = keywordTriage(symptomText);
  if (
    rules.extractedKeywords.length === 0 ||
    PRIORITY_COLOR_SEVERITY[rules.priorityColor] >= PRIORITY_COLOR_SEVERITY[result.priorityColor]
  ) {
    return { priorityColor: result.priorityColor, note: null };
  }
  return {
    priorityColor: rules.priorityColor,
    note: `Mô tả của bạn có dấu hiệu cần lưu ý: ${rules.extractedKeywords.join(', ')} - em nâng mức ưu tiên cho an toàn.`,
  };
}

/** Ghi nhận của mô hình thị giác trong `rawAiResponse.analysis.media` (nếu có). */
function mediaAnalysis(result: AiTriageResult): { findings: string | null; unusable: boolean } {
  const media = (result.raw as { analysis?: { media?: { findings?: unknown } } } | undefined)
    ?.analysis?.media;
  const findings =
    typeof media?.findings === 'string' && media.findings.trim()
      ? media.findings.trim().slice(0, 600)
      : null;
  if (!findings) return { findings: null, unusable: false };
  const plain = stripDiacritics(findings);
  const noPet =
    /\bkhong (thay|co|nhin thay|xuat hien|phat hien)\b[^.\n]{0,40}\b(thu cung|con vat|dong vat|cho|meo|vat nuoi)\b/;
  const unreadable =
    /\b(qua mo|bi mo|khong xem duoc|khong ro|man hinh (trong|mot mau)|chi (co|la) (mau|nen))\b/;
  return { findings, unusable: noPet.test(plain) || unreadable.test(plain) };
}

function buildAssessment(triage: ChatTriage | undefined, hasMedia: boolean): string {
  const danger =
    'Nếu bé có dấu hiệu nguy hiểm (khó thở, co giật, chảy máu, bỏ ăn uống hoàn toàn), bạn hãy đưa bé tới phòng khám ngay.';
  if (!triage && hasMedia) {
    // Chỉ có ảnh/video mà AI không đọc được: xin mô tả bằng chữ để lượt sau còn phân loại
    // theo từ khoá được, thay vì chỉ báo lỗi.
    return (
      'Em đã nhận ảnh/video của bé nhưng lúc này chưa đọc được ảnh tự động. ' +
      'Bạn mô tả giúp em bé đang có biểu hiện gì (nôn, tiêu chảy, ngứa, chảy máu, bỏ ăn...) và bao lâu rồi để em đánh giá mức độ nhé. ' +
      danger
    );
  }
  if (!triage) {
    return (
      'Dạ hiện hệ thống đánh giá AI đang tạm gián đoạn nên em chưa phân tích được triệu chứng. ' +
      danger
    );
  }
  const parts = [`🩺 **Mức độ ưu tiên:** ${PRIORITY_TEXT[triage.priorityColor]}`];
  if (triage.analyzedImages + triage.analyzedVideos > 0) {
    parts.push(
      `${triage.analyzedVideos > 0 && !triage.analyzedImages ? '🎥' : '📷'} Em đã phân tích kèm ${[
        triage.analyzedImages ? `${triage.analyzedImages} ảnh` : '',
        triage.analyzedVideos ? `${triage.analyzedVideos} video` : '',
      ]
        .filter(Boolean)
        .join(' và ')} bạn gửi.`,
    );
  } else if (hasMedia) {
    // Phân loại dự phòng chỉ đọc chữ: nói thật là ảnh chưa được xem.
    parts.push(
      '📷 Lúc này em chưa phân tích được ảnh/video tự động - ảnh vẫn được lưu để bác sĩ xem khi khám.',
    );
  }
  if (triage.mediaFindings) parts.push(`👁 **Ghi nhận từ ảnh/video:** ${triage.mediaFindings}`);
  if (triage.mediaUnusable) {
    parts.push(
      '⚠️ Ảnh/video bạn gửi **không thấy rõ thú cưng** (hoặc quá mờ) nên em chưa dựa vào được. ' +
        'Bạn chụp/quay lại **cận cảnh vùng bị bệnh** của bé, đủ sáng, giúp em nhé.',
    );
  }
  if (triage.reasoning) parts.push(`📋 **Nhận định sơ bộ:** ${triage.reasoning}`);
  if (triage.unsupportedSpecies) {
    parts.push(
      `ℹ️ Mô hình AI hiện chỉ gợi ý bệnh cho chó, mèo, thỏ và hamster. Với **${triage.unsupportedSpecies}**, ` +
        'em chỉ đánh giá mức độ khẩn cấp - bác sĩ sẽ khám và chẩn đoán trực tiếp.',
    );
  }
  if (triage.suspectedDiseases.length > 0) {
    parts.push(
      '🔍 **Khả năng tham khảo:**\n' +
        triage.suspectedDiseases
          .map((d, i) => `${i + 1}. ${d.name} (~${Math.round(d.confidence * 100)}%)`)
          .join('\n'),
    );
  }
  parts.push(`💡 ${PRIORITY_ADVICE[triage.priorityColor]}`);
  parts.push('_Đây là đánh giá sơ bộ của AI, không thay thế chẩn đoán của bác sĩ thú y._');
  return parts.join('\n\n');
}

function describeDeliveries(report: DeliveryReport | null | undefined): string {
  if (!report || report.deliveries.length === 0) {
    // Không có email và chưa cài app: không có kênh nào để gửi tin, lễ tân gọi xác nhận.
    return '📞 Lễ tân sẽ gọi điện xác nhận lịch hẹn với bạn. Bạn có thể bổ sung email để nhận xác nhận qua Gmail.\n';
  }
  const label = (channel: string) =>
    channel === 'EMAIL' ? 'Gmail' : channel === 'PUSH' ? 'thông báo trên app' : channel;
  // "A", "A và B", "A, B và C" - không lặp "và".
  const joinVi = (items: string[]) =>
    items.length <= 1
      ? (items[0] ?? '')
      : `${items.slice(0, -1).join(', ')} và ${items[items.length - 1]}`;
  // Thông báo trên app gửi tới thiết bị, không có "người nhận" đáng hiện ra.
  const target = (d: { channel: string; recipient: string }) =>
    d.channel === 'PUSH' ? label(d.channel) : `${label(d.channel)} (${d.recipient})`;
  const sent = report.deliveries.filter((d) => d.status === 'SENT');
  const failed = report.deliveries.filter((d) => d.status !== 'SENT');
  const lines: string[] = [];
  if (sent.length > 0) {
    lines.push(`✅ Đã gửi tin xác nhận qua ${joinVi(sent.map(target))}.`);
  }
  if (failed.length > 0) {
    lines.push(
      `⚠️ Chưa gửi được qua ${joinVi(failed.map((d) => label(d.channel)))} - hệ thống sẽ tự thử lại.`,
    );
  }
  if (report.simulated) {
    lines.push('_(Môi trường thử nghiệm: tin nhắn chỉ được ghi log, chưa gửi thật.)_');
  }
  return `${lines.join('\n')}\n`;
}

function vaccineGuide(speciesPrefix: string | undefined): string {
  const dog =
    '🐶 **Chó con** (tham khảo):\n' +
    '- 6-8 tuần tuổi: mũi 1 vắc-xin tổng hợp (5 hoặc 7 bệnh: Care, Parvo, viêm gan...)\n' +
    '- 9-11 tuần: mũi 2 · 12-14 tuần: mũi 3 + **dại**\n' +
    '- Sau đó nhắc lại vắc-xin tổng hợp và dại **mỗi năm một lần**';
  const cat =
    '🐱 **Mèo con** (tham khảo):\n' +
    '- 8-9 tuần tuổi: mũi 1 vắc-xin 4 bệnh (giảm bạch cầu, viêm mũi khí quản, Calici, Chlamydia)\n' +
    '- 12 tuần: mũi 2 + **dại** · 16 tuần: mũi 3 (nếu bác sĩ chỉ định)\n' +
    '- Sau đó nhắc lại **mỗi năm một lần**';
  const body = speciesPrefix === 'cho' ? dog : speciesPrefix === 'meo' ? cat : `${dog}\n\n${cat}`;
  return (
    `Dạ lịch tiêm phòng cơ bản như sau:\n\n${body}\n\n` +
    'Lịch cụ thể tuỳ thể trạng và loại vắc-xin - bác sĩ sẽ tư vấn khi khám. Sau mỗi mũi, phòng khám ' +
    'tự **nhắc lịch mũi kế tiếp qua Gmail và thông báo trên app**. Bạn muốn em đặt lịch tiêm cho bé không ạ?'
  );
}

/** Dùng trong test: tách để không phải dựng cả service. */
export const __testing = { formatSlot, describeDeliveries, buildAssessment };
