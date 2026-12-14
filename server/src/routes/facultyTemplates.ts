import {Router} from 'express'
import{
    getFacultyTemplateDashboard,
    createFacultyTemplate,
    updateFacultyTemplate,
    deleteFacultyTemplate,
    approveTemplateProposal,
    rejectTemplateProposal,
} from '../controllers/facultyTemplateController.js'
import { verifyToken } from '../middleware/auth.js';
import { largeJson } from '../middleware/bodyLimits.js';

const router = Router()

// Whole-template saves can exceed the app-wide 100 kB JSON limit — parsed
// per route after auth (middleware/bodyLimits.ts).
const big = largeJson('1mb')

router.get('/dashboard', verifyToken, getFacultyTemplateDashboard)
router.post('/', verifyToken, big, createFacultyTemplate)
router.put('/:templateId', verifyToken, big, updateFacultyTemplate)
router.delete('/:templateId', verifyToken, big, deleteFacultyTemplate)
router.post('/proposals/:templateId/approve', verifyToken, big, approveTemplateProposal)
router.post('/proposals/:templateId/reject', verifyToken, big, rejectTemplateProposal)

export default router;